// Raw answers live only in local variables. Nothing is written to a table, a log or an AI provider.

import { Router, type Request, type Response } from 'express';
import type { PublicLibraryForm } from '../../../shared/forms.ts';
import type { Entitlement } from '../../credits/entitlements.ts';
import { isProActive } from '../../credits/entitlements.ts';
import { hasScope } from '../../providers/oauth.ts';
import { FORMS_RESPONSES_READONLY_SCOPE } from '../providers/google/adapter.ts';
import { createGoogleFormsClient, GoogleFormsApiError, type GoogleFormsClient, type GoogleFormItemResource } from '../providers/google/client.ts';
import { withRetry } from '../providers/google/retry.ts';
import type { AuthorizedConnection } from '../../providers/service.ts';
import type { SessionUser } from '../../providers/service.ts';
import { consumeRequestLimit, setRateLimitHeaders, type AbuseScope, type RateLimitStore } from '../../security/rate-limit.ts';
import { csvFilename, csvPreamble, csvResponseLine, type ExportQuestion } from './export.ts';
import { summarizeResponses, type FormInsights, type InsightQuestion } from './summary.ts';

export interface InsightsRouterDeps {
  getSession: (req: Request) => Promise<SessionUser | null>;
  getForm: (userId: string, id: string) => Promise<{ ok: true; form: PublicLibraryForm } | { ok: false }>;
  entitlement: (userId: string) => Promise<Pick<Entitlement, 'plan' | 'subscriptionStatus'>>;
  getConnection: (userId: string, provider: string) => Promise<AuthorizedConnection>;
  googleClient?: GoogleFormsClient;
  abuseLimiter?: RateLimitStore;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const MAX_PAGES = 5;
const SUMMARY_PAGE_SIZE = 200;

// The cap protects the server: 400 pages of 1,000. Past that the file says so instead of ending quietly.
const EXPORT_PAGE_SIZE = 1_000;
const MAX_EXPORT_PAGES = 400;

const SITE_URL = 'intake.calder.click';

function questionKind(questionType: string | undefined): InsightQuestion['kind'] {
  if (questionType === 'multiple_choice' || questionType === 'dropdown' || questionType === 'checkboxes') return 'choice';
  if (questionType === 'scale' || questionType === 'rating') return 'scale';
  if (questionType === 'short_text' || questionType === 'long_text' || questionType === 'date' || questionType === 'time') return 'text';
  return 'other';
}

function isQuestion(item: unknown): item is GoogleFormItemResource & { questionId: string; title: string } {
  return !!item && typeof item === 'object' && 'kind' in item && (item as GoogleFormItemResource).kind === 'question'
    && typeof (item as GoogleFormItemResource).questionId === 'string'
    && typeof (item as GoogleFormItemResource).title === 'string';
}

type LiveConnection = Extract<AuthorizedConnection, { ok: true }>;

interface Access {
  user: SessionUser;
  form: PublicLibraryForm & { providerFormId: string };
  connection: LiveConnection;
}

export function createInsightsRouter(deps: InsightsRouterDeps): Router {
  const router = Router();
  const google = deps.googleClient ?? createGoogleFormsClient();
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep;

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  async function authorize(req: Request, res: Response, scope: AbuseScope): Promise<Access | null> {
    const user = await deps.getSession(req).catch(() => null);
    if (!user) {
      res.status(401).json({ error: 'You are not signed in. Sign in, then try again.' });
      return null;
    }

    if (deps.abuseLimiter) {
      try {
        const decision = await consumeRequestLimit(deps.abuseLimiter, scope, user.id, req);
        if (!decision.ok) {
          if (decision.reason === 'rate_limited') setRateLimitHeaders(res, decision.retryAfterSeconds);
          res.status(decision.reason === 'rate_limited' ? 429 : 503).json({ error: 'Too many requests. Wait briefly and try again.' });
          return null;
        }
      } catch {
        res.status(503).json({ error: 'Response reading is temporarily unavailable.' });
        return null;
      }
    }

    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const found = await deps.getForm(user.id, id).catch(() => null);
    // One response for missing, foreign, non-Google and unfinished forms, so existence and ownership never leak.
    if (!found || !found.ok || found.form.provider !== 'google' || found.form.status !== 'created' || !found.form.providerFormId) {
      res.status(404).json({ error: 'Form not found.' });
      return null;
    }
    const form = found.form as PublicLibraryForm & { providerFormId: string };

    const entitlement = await deps.entitlement(user.id).catch(() => null);
    if (!entitlement || !isProActive(entitlement)) {
      res.status(403).json({ error: 'Response insights need Pro.', code: 'pro_required' });
      return null;
    }

    const connection = await deps.getConnection(user.id, 'google').catch(() => null);
    if (!connection || connection.ok !== true) {
      res.status(403).json({ error: 'Reconnect Google Forms first.', code: 'reauthorization_required' });
      return null;
    }
    if (!hasScope(connection.scopes, FORMS_RESPONSES_READONLY_SCOPE)) {
      res.status(403).json({ error: 'Enable response reading first.', code: 'responses_scope_required' });
      return null;
    }

    return { user, form, connection };
  }

  function googleFailure(res: Response, error: unknown): void {
    const info = error instanceof GoogleFormsApiError ? error.info : null;
    if (info && (info.httpStatus === 401 || info.httpStatus === 403)) {
      res.status(403).json({ error: 'Google refused the request. Reconnect Google Forms.', code: 'reauthorization_required' });
      return;
    }
    res.status(502).json({ error: 'Google did not answer. Try again shortly.' });
  }

  router.get('/:id/insights', async (req, res) => {
    const access = await authorize(req, res, 'forms.provider_read');
    if (!access) return;
    const { form, connection } = access;

    try {
      const resource = await google.getForm(connection.accessToken, form.providerFormId);
      const questions: InsightQuestion[] = (resource.items ?? [])
        .filter(isQuestion)
        .map(item => ({
          id: item.questionId,
          title: item.title,
          kind: questionKind(item.questionType),
          options: item.options?.map(option => option.value).filter(Boolean) as string[],
        }));

      const allAnswers: Array<Record<string, string[]>> = [];
      let pageToken: string | undefined;
      let truncated = false;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        // eslint-disable-next-line no-await-in-loop
        const batch = await google.listResponses(connection.accessToken, form.providerFormId, { pageSize: SUMMARY_PAGE_SIZE, pageToken });
        allAnswers.push(...batch.responses.map(response => response.answers));
        pageToken = batch.nextPageToken ?? undefined;
        if (!pageToken) break;
        if (page === MAX_PAGES - 1) truncated = true;
      }
      const summary: FormInsights = summarizeResponses(questions, allAnswers);
      summary.truncated = truncated;
      return res.json({ status: 'ready', formId: form.id, title: form.title, insights: summary });
    } catch (error) {
      return googleFailure(res, error);
    }
  });

  // The first page is fetched before any header is sent, so fixable failures still get a JSON
  // error and a real status. Later failures are written into the file.
  router.get('/:id/insights/export.csv', async (req, res) => {
    const access = await authorize(req, res, 'forms.export');
    if (!access) return;
    const { form, connection } = access;
    const token = connection.accessToken;
    const formId = form.providerFormId;

    // Nothing from the query string is forwarded to Google.
    const since = readSince(req);
    if (since === 'invalid') {
      return res.status(400).json({ error: 'The "since" date must be an ISO 8601 timestamp, like 2026-01-01T00:00:00Z.', code: 'invalid_since' });
    }
    const sinceExclusive = req.query.since_exclusive === '1' || req.query.since_exclusive === 'true';

    let questions: ExportQuestion[];
    let firstPage: Awaited<ReturnType<GoogleFormsClient['listResponses']>>;
    try {
      const [resource, page] = await Promise.all([
        google.getForm(token, formId),
        fetchPage(token, formId, { since, sinceExclusive }),
      ]);
      questions = (resource.items ?? []).filter(isQuestion).map(item => ({ id: item.questionId, title: item.title }));
      firstPage = page;
    } catch (error) {
      // Nothing written yet, so this is still a normal error response.
      return googleFailure(res, error);
    }

    if (firstPage.responses.length === 0 && !firstPage.nextPageToken) {
      // An empty form gets an error, not a one-line file that looks like a working export.
      return res.status(404).json({
        error: since
          ? 'No responses match that date. Try an earlier date, or export everything.'
          : 'This form has no responses yet. Share it and responses will show up here.',
        code: 'no_responses',
      });
    }

    const exportedAt = now();
    const filename = csvFilename(exportedAt);
    res.status(200);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A download has no reason to run as a page.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");

    const write = async (chunk: string): Promise<boolean> => {
      if (res.writableEnded || res.destroyed) return false;
      if (res.write(chunk)) return true;
      // Backpressure: a slow reader slows the paging instead of buffering the whole form.
      return new Promise<boolean>(resolve => res.once('drain', () => resolve(!res.destroyed)));
    };

    let finished = false;
    let incomplete = false;
    try {
      await write(csvPreamble({ formTitle: form.title, questions, responses: [], exportedAt, siteUrl: SITE_URL }));

      const seen = new Set<string>();
      let written = 0;
      let page = firstPage;
      let pageToken = firstPage.nextPageToken ?? null;
      let pages = 1;

      for (;;) {
        for (const response of page.responses) {
          // A page token should never repeat a response, but a duplicate row is a real data bug, so check.
          if (seen.has(response.responseId)) continue;
          seen.add(response.responseId);
          // eslint-disable-next-line no-await-in-loop
          const more = await write(csvResponseLine(questions, response));
          if (!more) return; // the reader went away; stop spending quota
          written += 1;
        }
        if (!pageToken) break;
        if (pages >= MAX_EXPORT_PAGES) {
          await write(`# STOPPED: this export reached the ${MAX_EXPORT_PAGES * EXPORT_PAGE_SIZE} response limit. The file is incomplete.\r\n`);
          incomplete = true;
          break;
        }
        try {
          // eslint-disable-next-line no-await-in-loop
          page = await fetchPage(token, formId, { since, sinceExclusive, pageToken });
        } catch (error) {
          // Headers are already sent, so report the failure in the file.
          const info = error instanceof GoogleFormsApiError ? error.info : null;
          const reason = info && (info.httpStatus === 401 || info.httpStatus === 403)
            ? 'Google stopped accepting the connection. Reconnect Google Forms, then export again.'
            : 'Google did not answer. Export again in a few minutes.';
          await write(`# INCOMPLETE: ${written} responses were written before this happened. ${reason}\r\n`);
          incomplete = true;
          break;
        }
        pageToken = page.nextPageToken ?? null;
        pages += 1;
      }

      // An early stop never gets the end line, so it cannot pass for complete.
      if (!incomplete) await write(`# End of export. ${written} ${written === 1 ? 'response' : 'responses'} written.\r\n`);
      finished = true;
    } finally {
      if (!finished) res.destroy();
      else res.end();
    }
  });

  function fetchPage(
    accessToken: string,
    formId: string,
    query: { since?: string; sinceExclusive?: boolean; pageToken?: string },
  ) {
    return withRetry(
      () => google.listResponses(accessToken, formId, {
        pageSize: EXPORT_PAGE_SIZE,
        pageToken: query.pageToken,
        since: query.since,
        sinceExclusive: query.sinceExclusive,
      }),
      sleep ? { sleep } : {},
    );
  }

  return router;
}

// Passed on as a validated timestamp, never a raw filter string.
function readSince(req: Request): string | undefined | 'invalid' {
  const raw = req.query.since;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return 'invalid';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : 'invalid';
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : 'invalid';
}

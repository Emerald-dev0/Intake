// Another person's form is a 404, not a 403, so its existence is never confirmed.

import express, { Router, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import { DevError, type DevService } from './service.ts';
import { DevStoreConflictError, type DevFormDefinition } from './contracts.ts';
import { DEV_FORM_ACTIONS, type DevFormAction, type DevStore } from './contracts.ts';
import { summarizeResponses, type InsightQuestion } from '../forms/insights/summary.ts';
import { MAX_ANSWERS_READ, type DevInsightModel } from './insights.ts';
import {
  DevProposalError,
  MAX_PROPOSAL_CLARIFICATION,
  MAX_PROPOSAL_REQUEST,
  proposalToFields,
  type DevFormComposer,
} from './compose.ts';
import { emptyDefinition, slugify, validateDefinition } from './validation.ts';
import { costForFormCreation, MIN_CREATION_COST } from '../credits/pricing.ts';
import { hashOperationRequest, OperationKeyConflictError, type AiOperationRunner } from '../ai/operations.ts';

export interface DevRouterDeps {
  service: DevService;
  store: DevStore;
  getSession: (req: Request) => Promise<{ id: string; email: string; name: string } | null>;
  insights?: {
    runner: AiOperationRunner;
    model: DevInsightModel;
    cost: number;
  };
  compose?: {
    runner: AiOperationRunner;
    model: DevFormComposer;
  };
}

function insightKind(type: string): InsightQuestion['kind'] {
  if (type === 'dropdown' || type === 'single_choice' || type === 'multiple_choice') return 'choice';
  if (type === 'short_text' || type === 'long_text') return 'text';
  if (type === 'checkbox') return 'other';
  return 'other';
}

// The same answers give the same key, so a repeat is not charged twice.
function insightsOperationKey(formId: string, total: number, latest: string | undefined): string {
  const digest = createHash('sha256').update(`${formId}:${total}:${latest ?? ''}`).digest('hex').slice(0, 16);
  return `devi_${formId.slice(0, 16)}_${digest}`;
}

const DEFINITION_LIMIT = '128kb';

type ProposalOutcome =
  | { status: 'needs_clarification'; question: string }
  | { status: 'unsupported'; explanation: string }
  | { status: 'ready'; title: string; definition: DevFormDefinition; reply: string; description: string };

// An invalid date is ignored, not refused, so a slightly wrong filter still shows answers.
function readDay(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function createDevRouter(deps: DevRouterDeps): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  // Session first, so an unauthenticated caller never reaches a handler.
  router.use(async (req, res, next) => {
    try {
      const user = await deps.getSession(req);
      if (!user) {
        res.status(401).json({ error: 'not_authenticated', message: 'You are not signed in. Sign in, then try again.' });
        return;
      }
      res.locals.user = user;
      next();
    } catch {
      res.status(503).json({ error: 'storage_unavailable', message: 'Intake is temporarily unavailable. Please try again later.' });
    }
  });

  const userId = (res: Response): string => (res.locals.user as { id: string }).id;
  const now = (): Date => deps.service.now();

  const freeSlug = async (person: string, projectId: string, title: string): Promise<string> => {
    const base = slugify(title) || 'form';
    const taken = new Set((await deps.service.listForms(person, projectId)).map(form => form.slug));
    if (!taken.has(base)) return base;
    for (let suffix = 2; suffix < 100; suffix += 1) {
      const candidate = `${base.slice(0, 54)}-${suffix}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${base.slice(0, 50)}-${Date.now().toString(36)}`;
  };

  // Concurrent retries of one proposal queue here, so the second finds the first form instead
  // of calling the model again. The unique source operation key covers other processes.
  const proposalLocks = new Map<string, Promise<void>>();
  const withProposalLock = async <T>(lockKey: string, work: () => Promise<T>): Promise<T> => {
    const previous = proposalLocks.get(lockKey) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>(resolve => { release = resolve; });
    const queued = previous.then(() => current);
    proposalLocks.set(lockKey, queued);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (proposalLocks.get(lockKey) === queued) proposalLocks.delete(lockKey);
    }
  };

  const handle = (error: unknown, res: Response): void => {
    if (error instanceof DevError) {
      res.status(error.status).json({ error: error.code, message: error.message, ...(error.details ? { fieldErrors: error.details } : {}) });
      return;
    }
    res.status(500).json({ error: 'dev_failed', message: 'The developer workspace could not complete that request.' });
  };

  router.get('/usage', async (_req, res) => {
    try {
      const projects = await deps.service.listProjects(userId(res));
      const since = new Date(now().getTime() - 30 * 24 * 60 * 60 * 1000);
      const days = await deps.store.listUsage({ since });
      const byProject = new Map<string, { accepted: number; rejected: number; bytes: number }>();
      for (const day of days) {
        const current = byProject.get(day.projectId) ?? { accepted: 0, rejected: 0, bytes: 0 };
        current.accepted += day.accepted;
        current.rejected += day.rejected;
        current.bytes += day.bytes;
        byProject.set(day.projectId, current);
      }
      const rows = projects.map(project => ({
        projectId: project.id,
        name: project.name,
        slug: project.slug,
        ...(byProject.get(project.id) ?? { accepted: 0, rejected: 0, bytes: 0 }),
      }));
      res.json({
        windowDays: 30,
        projects: rows,
        totals: rows.reduce((sum, row) => ({
          accepted: sum.accepted + row.accepted,
          rejected: sum.rejected + row.rejected,
          bytes: sum.bytes + row.bytes,
        }), { accepted: 0, rejected: 0, bytes: 0 }),
      });
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/projects', async (_req, res) => {
    try {
      const projects = await deps.service.listProjects(userId(res));
      res.json({ projects });
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/projects', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    try {
      const project = await deps.service.createProject(userId(res), {
        name: req.body?.name,
        slug: req.body?.slug,
        description: req.body?.description,
      });
      res.status(201).json({ project });
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/projects/:projectId/notifications', async (req, res) => {
    try {
      const preference = await deps.service.getNotificationPreference(userId(res), req.params.projectId);
      res.json(preference);
    } catch (error) {
      handle(error, res);
    }
  });

  router.put('/projects/:projectId/notifications', express.json({ limit: '4kb', strict: true }), async (req, res) => {
    try {
      const preference = await deps.service.setNotificationPreference(userId(res), req.params.projectId, {
        mode: req.body?.mode,
        threshold: req.body?.threshold,
      });
      res.json(preference);
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/projects/:projectId', async (req, res) => {
    try {
      const detail = await deps.service.getProjectDetail(userId(res), req.params.projectId);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  router.patch('/projects/:projectId', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    try {
      const project = await deps.service.updateProject(userId(res), req.params.projectId, {
        name: req.body?.name,
        description: req.body?.description,
      });
      res.json({ project });
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/projects/:projectId/forms', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    try {
      const detail = await deps.service.createForm(userId(res), req.params.projectId, {
        name: req.body?.name,
        slug: req.body?.slug,
      });
      res.status(201).json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/projects/:projectId/forms/propose', express.json({ limit: '16kb', strict: true }), async (req, res) => {
    if (!deps.compose) {
      res.status(503).json({ error: 'proposal_unavailable', message: 'Writing questions is not available on this server right now.' });
      return;
    }
    const request = typeof req.body?.request === 'string' ? req.body.request.trim() : '';
    const clarification = typeof req.body?.clarification === 'string' ? req.body.clarification.trim() : '';
    if (!request || request.length > MAX_PROPOSAL_REQUEST) {
      res.status(400).json({ error: 'invalid_request', message: `Describe the form in up to ${MAX_PROPOSAL_REQUEST} characters.` });
      return;
    }
    if (clarification.length > MAX_PROPOSAL_CLARIFICATION) {
      res.status(400).json({ error: 'invalid_request', message: `That answer is longer than ${MAX_PROPOSAL_CLARIFICATION} characters.` });
      return;
    }

    try {
      // Check ownership before paying for a model call.
      const project = (await deps.service.getProjectDetail(userId(res), req.params.projectId)).project;

      const key = deps.compose.runner.operationKey(req.body?.operationId);
      const requestHash = hashOperationRequest({ projectId: project.id, request, clarification });
      // The stored key binds this account, project, client key and request content together.
      // Reusing the client key for anything else is a different proposal and is charged as one.
      const boundKey = `dev_${hashOperationRequest({
        userId: userId(res), projectId: project.id, operationKey: key, requestHash,
      }).slice(0, 60)}`;

      await withProposalLock(boundKey, async () => {
        // A retried proposal returns the same form, not a copy, and burns no model call.
        const existing = await deps.service.getFormBySourceOperationKey(userId(res), project.id, boundKey);
        if (existing) {
          const written = existing.draftVersion?.definition.fields.length ?? 0;
          res.status(200).json({
            status: 'ready',
            form: existing,
            reply: '',
            description: '',
            cost: {
              credits: costForFormCreation({ questionCount: written, conditionalCount: 0 }),
              status: 'already_charged',
            },
          });
          return;
        }

        // The model runs and the actual cost is charged before anything is persisted, so a
        // charge that fails leaves no form behind. A persist that fails after charging is
        // recovered by the retry: same bound key, already charged, form written then.
        const outcome = await deps.compose!.runner.run<ProposalOutcome>({
          userId: userId(res),
          operationType: 'form_create',
          operationKey: key,
          requestHash,
          minimumCost: MIN_CREATION_COST,
          execute: async () => {
            const proposal = await deps.compose!.model.propose({
              request,
              ...(clarification ? { clarification } : {}),
            });
            if (proposal.status !== 'ready') return { kind: 'no_result' as const, value: proposal };

            const fields = proposalToFields(proposal.fields);
            const base = emptyDefinition();
            const validated = validateDefinition(
              { ...base, fields, submitLabel: 'Submit' },
              { requireFields: true },
            );
            if (!validated.ok) {
              throw new DevProposalError('model_invalid_output', 'Intake could not turn the model’s questions into a form. No credits were spent.');
            }
            return {
              kind: 'usable' as const,
              value: {
                status: 'ready' as const, title: proposal.title, definition: validated.value,
                reply: proposal.reply, description: proposal.description,
              },
              cost: costForFormCreation({ questionCount: fields.length, conditionalCount: 0 }),
            };
          },
        });

        if (!outcome.ok) {
          const code = (outcome.error as { code?: string } | null)?.code ?? 'model_unavailable';
          res.status(code === 'insufficient_credits' ? 402 : code === 'operation_key_conflict' ? 409 : 502).json({
            error: code,
            message: code === 'insufficient_credits'
              ? 'You do not have enough credits to write these questions right now.'
              : outcome.error instanceof OperationKeyConflictError
                ? outcome.error.message
                : 'The questions could not be written. No credits were spent.',
          });
          return;
        }

        const value = outcome.value;
        if (value.status !== 'ready') {
          res.status(200).json({
            status: value.status,
            ...(value.status === 'needs_clarification' ? { question: value.question } : { explanation: value.explanation }),
            cost: { credits: outcome.charge.cost, status: outcome.charge.status },
          });
          return;
        }

        let detail = null;
        let createdHere = true;
        for (let attempt = 0; attempt < 8 && !detail; attempt += 1) {
          const slug = await freeSlug(userId(res), project.id, value.title);
          try {
            detail = await deps.service.createForm(userId(res), project.id, {
              name: value.title,
              slug,
              sourceOperationKey: boundKey,
              definition: value.definition,
            });
          } catch (error) {
            if (error instanceof DevStoreConflictError && error.code === 'source_operation_key_conflict') {
              // Another process won the same proposal. Return its form, never a second one.
              detail = await deps.service.getFormBySourceOperationKey(userId(res), project.id, boundKey);
              createdHere = false;
              if (!detail) throw error;
            } else if (error instanceof DevError && error.code === 'slug_taken') {
              continue;
            } else {
              throw error;
            }
          }
        }
        if (!detail) {
          throw new DevError(409, 'slug_taken', 'That project already has a form with this address.');
        }

        res.status(createdHere ? 201 : 200).json({
          status: 'ready',
          form: detail,
          reply: createdHere ? value.reply : '',
          description: createdHere ? value.description : '',
          cost: { credits: outcome.charge.cost, status: outcome.charge.status },
        });
      });
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/forms/:formId', async (req, res) => {
    try {
      const detail = await deps.service.getFormDetail(userId(res), req.params.formId);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  router.put('/forms/:formId/definition', express.json({ limit: DEFINITION_LIMIT, strict: true }), async (req, res) => {
    try {
      const detail = await deps.service.saveDefinition(userId(res), req.params.formId, req.body?.definition ?? req.body);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/forms/:formId/publish', async (req, res) => {
    try {
      const detail = await deps.service.publish(userId(res), req.params.formId);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/forms/:formId/insights', async (req, res) => {
    if (!deps.insights) {
      res.status(503).json({ error: 'insights_unavailable', message: 'Summaries are not available on this server right now.' });
      return;
    }
    try {
      const detail = await deps.service.getFormDetail(userId(res), req.params.formId);
      const definition = detail.publishedVersion?.definition ?? detail.draftVersion?.definition ?? null;
      const fields = definition?.fields ?? [];
      if (fields.length === 0) {
        res.status(400).json({ error: 'no_questions', message: 'This form has no questions, so there is nothing to summarise.' });
        return;
      }

      const page = await deps.service.listSubmissions(userId(res), detail.form.id, { limit: MAX_ANSWERS_READ });
      if (page.total === 0) {
        res.status(400).json({ error: 'no_answers', message: 'This form has no answers yet, so there is nothing to summarise.' });
        return;
      }

      const questions: InsightQuestion[] = fields.map(field => ({
        id: field.id,
        title: field.label,
        kind: insightKind(field.type),
        options: field.options.length ? field.options : undefined,
      }));
      const allAnswers = page.items.map(item => {
        const row: Record<string, string[]> = {};
        for (const field of fields) {
          const value = item.answers[field.id];
          if (value === undefined) continue;
          row[field.id] = Array.isArray(value) ? value : [String(value)];
        }
        return row;
      });

      const statistics = summarizeResponses(questions, allAnswers);

      const latest = page.items[0]?.submittedAt.toISOString() ?? '';
      const key = insightsOperationKey(detail.form.id, page.total, latest);
      const outcome = await deps.insights.runner.run({
        userId: userId(res),
        operationType: 'dev_insights',
        operationKey: key,
        requestHash: hashOperationRequest({ formId: detail.form.id, total: page.total, latest, statistics }),
        minimumCost: deps.insights.cost,
        execute: async () => {
          const result = await deps.insights!.model.summarize({
            questions: questions.map(question => ({ id: question.id, title: question.title, kind: question.kind })),
            answers: allAnswers,
            totalAnswers: page.total,
          });
          return { kind: 'usable' as const, value: result, cost: deps.insights!.cost };
        },
      });

      if (!outcome.ok) {
        const code = (outcome.error as { code?: string } | null)?.code ?? 'model_unavailable';
        res.status(code === 'insufficient_credits' ? 402 : code === 'operation_key_conflict' ? 409 : 502).json({
          error: code,
          message: code === 'insufficient_credits'
            ? 'You do not have enough credits for a summary right now.'
            : outcome.error instanceof OperationKeyConflictError
              ? outcome.error.message
              : 'The summary could not be produced. No credits were spent.',
        });
        return;
      }

      res.json({
        summary: outcome.value.summary,
        highlights: outcome.value.highlights,
        caveats: outcome.value.caveats,
        statistics,
        answersRead: allAnswers.length,
        answersTotal: page.total,
        cost: { credits: outcome.charge.cost, status: outcome.charge.status },
      });
    } catch (error) {
      if (error instanceof DevError) {
        res.status(error.status).json({ error: error.code, message: error.message });
        return;
      }
      res.status(500).json({ error: 'insights_failed', message: 'The summary could not be produced. No credits were spent.' });
    }
  });

  router.get('/forms/:formId/submissions', async (req, res) => {
    try {
      const page = await deps.service.listSubmissions(userId(res), req.params.formId, {
        search: typeof req.query.q === 'string' ? req.query.q : undefined,
        since: readDay(req.query.since),
        until: readDay(req.query.until),
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
        offset: typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined,
      });
      res.json(page);
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/forms/:formId/submissions.csv', async (req, res) => {
    try {
      const { filename, csv } = await deps.service.exportSubmissionsCsv(userId(res), req.params.formId);
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="${filename}"`);
      res.set('Cache-Control', 'no-store');
      res.send(csv);
    } catch (error) {
      handle(error, res);
    }
  });

  router.get('/submissions/:submissionId', async (req, res) => {
    try {
      const detail = await deps.service.getSubmission(userId(res), req.params.submissionId);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  // Delete cannot be undone, so it needs the form's address and a live form is refused.
  router.delete('/forms/:formId', express.json({ limit: '8kb', strict: true }), async (req, res) => {
    const confirmation = typeof req.body?.confirm === 'string' ? req.body.confirm : '';
    try {
      await deps.service.deleteForm(userId(res), req.params.formId, confirmation);
      res.json({ deleted: true });
    } catch (error) {
      handle(error, res);
    }
  });

  router.post('/forms/:formId/state', express.json({ limit: '8kb', strict: true }), async (req, res) => {
    const action = req.body?.action as DevFormAction | undefined;
    if (!action || !DEV_FORM_ACTIONS.includes(action)) {
      res.status(400).json({ error: 'invalid_action', message: 'That form action is not recognised.' });
      return;
    }
    try {
      const detail = await deps.service.applyAction(userId(res), req.params.formId, action);
      res.json(detail);
    } catch (error) {
      handle(error, res);
    }
  });

  return router;
}

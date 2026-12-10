// The spreadsheet is the ledger, not the database. Google has no transaction spanning an append
// and our bookkeeping, so every run reads the sheet's Response ID column and skips ids already
// there. Appends are never retried within a run. The cursor is an inclusive lower bound because
// two responses can share an instant. Every write is fenced on the run's lease id.

import type { PublicLibraryForm } from '../../../shared/forms.ts';
import { hasScope } from '../../providers/oauth.ts';
import { SHEETS_SCOPE, type AuthorizedConnection } from '../../providers/service.ts';
import type { GoogleFormItemResource, GoogleFormResponse, GoogleFormsClient } from '../providers/google/client.ts';
import { GoogleFormsApiError } from '../providers/google/client.ts';
import { withRetry } from '../providers/google/retry.ts';
import { METADATA_HEADERS, responseCells, type ExportQuestion } from '../insights/export.ts';
import { GoogleSheetsApiError, type GoogleSheetsClient } from './client.ts';
import { StaleSyncRunError, type SheetSyncErrorCode, type SheetSyncRecord, type SheetsSyncStore } from './store.ts';

export const MAX_ROWS_PER_RUN = 2_000;
export const DEFAULT_PAGE_SIZE = 500;
export const ROWS_PER_APPEND = 400;
export const IDLE_INTERVAL_MS = 5 * 60 * 1000;
export const ACTIVE_INTERVAL_MS = 60 * 1000;
export const MAX_RETRY_DELAY_MS = 30 * 60 * 1000;

export type SyncableForm = Pick<PublicLibraryForm, 'id' | 'title' | 'provider' | 'status' | 'providerFormId'>;

export interface SheetsSyncDeps {
  syncs: SheetsSyncStore;
  google: GoogleFormsClient;
  sheets: GoogleSheetsClient;
  getConnection: (userId: string) => Promise<AuthorizedConnection>;
  getForm: (userId: string, formId: string) => Promise<{ ok: true; form: SyncableForm } | { ok: false }>;
  now?: () => Date;
  // A label only: response text, emails and tokens never reach a log.
  onError?: (label: string) => void;
  maxRowsPerRun?: number;
  pageSize?: number;
  rowsPerAppend?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type SyncOutcome = 'up_to_date' | 'more' | 'deferred' | 'failed';

export interface SyncResult {
  outcome: SyncOutcome;
  written: number;
  syncedCount: number;
  errorCode: SheetSyncErrorCode | null;
}

function isQuestion(item: unknown): item is GoogleFormItemResource & { questionId: string; title: string } {
  return !!item && typeof item === 'object' && 'kind' in item && (item as GoogleFormItemResource).kind === 'question'
    && typeof (item as GoogleFormItemResource).questionId === 'string'
    && typeof (item as GoogleFormItemResource).title === 'string';
}

function questionsOf(items: readonly GoogleFormItemResource[] | undefined): ExportQuestion[] {
  return (items ?? []).filter(isQuestion).map(item => ({ id: item.questionId, title: item.title }));
}

export function headerFor(questions: readonly ExportQuestion[]): string[] {
  return [...METADATA_HEADERS, ...questions.map(question => question.title)];
}

// Ids and titles: a rename or reorder changes what a column means and needs a deliberate restart.
export function headerSignature(questions: readonly ExportQuestion[]): string {
  return JSON.stringify(questions.map(question => [question.id, question.title]));
}

function submittedAt(response: GoogleFormResponse): Date | null {
  const value = response.lastSubmittedTime ?? response.createTime;
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function laterOf(current: Date | null, candidate: Date | null): Date | null {
  if (!candidate) return current;
  if (!current) return candidate;
  return candidate.getTime() > current.getTime() ? candidate : current;
}

export function retryDelayMs(attempt: number): number {
  const step = Math.min(MAX_RETRY_DELAY_MS, 30_000 * 2 ** Math.max(0, Math.min(10, attempt - 1)));
  // Jitter, so a Google outage does not bring every form back at once.
  return step + Math.floor(Math.random() * 5_000);
}

// `malformed_response` is temporary: usually a transient gateway page.
export function classifyFailure(error: unknown): { code: SheetSyncErrorCode; permanent: boolean } {
  if (error instanceof GoogleSheetsApiError) {
    const { httpStatus } = error.info;
    if (httpStatus === 401 || httpStatus === 403) return { code: 'permission_revoked', permanent: true };
    if (httpStatus === 404) return { code: 'destination_unavailable', permanent: true };
    // A deleted tab or spreadsheet answers 400.
    if (httpStatus === 400) return { code: 'destination_unavailable', permanent: true };
    if (httpStatus === 429) return { code: 'rate_limited', permanent: false };
    return { code: 'sheets_unavailable', permanent: false };
  }
  if (error instanceof GoogleFormsApiError) {
    const { httpStatus } = error.info;
    if (httpStatus === 401 || httpStatus === 403) return { code: 'permission_revoked', permanent: true };
    if (httpStatus === 404) return { code: 'form_unavailable', permanent: true };
    return { code: 'forms_unavailable', permanent: false };
  }
  return { code: 'internal_error', permanent: false };
}

export async function runSync(sync: SheetSyncRecord, runId: string, deps: SheetsSyncDeps): Promise<SyncResult> {
  const now = deps.now ?? (() => new Date());
  const maxRows = deps.maxRowsPerRun ?? MAX_ROWS_PER_RUN;
  const pageSize = deps.pageSize ?? DEFAULT_PAGE_SIZE;
  const rowsPerAppend = deps.rowsPerAppend ?? ROWS_PER_APPEND;
  const attempts = sync.attempt;

  async function stop(input: { code: SheetSyncErrorCode; permanent: boolean }): Promise<SyncResult> {
    const retryAt = input.permanent
      ? new Date(now().getTime() + 24 * 60 * 60 * 1000)
      : new Date(now().getTime() + retryDelayMs(attempts));
    try {
      await deps.syncs.fail(sync.id, runId, {
        status: input.permanent ? 'failed' : 'delayed',
        code: input.code,
        retryAt,
      });
    } catch (error) {
      if (!(error instanceof StaleSyncRunError)) deps.onError?.('Sheet sync failure could not be recorded');
    }
    return { outcome: input.permanent ? 'failed' : 'deferred', written: 0, syncedCount: sync.syncedCount, errorCode: input.code };
  }

  const connection = await deps.getConnection(sync.userId).catch(() => null);
  if (!connection || connection.ok !== true || !hasScope(connection.scopes, SHEETS_SCOPE)) {
    return stop({ code: 'permission_revoked', permanent: true });
  }
  const token = connection.accessToken;

  const found = await deps.getForm(sync.userId, sync.formId).catch(() => null);
  if (!found || !found.ok || found.form.provider !== 'google' || found.form.status !== 'created' || !found.form.providerFormId) {
    return stop({ code: 'form_unavailable', permanent: true });
  }
  const form = found.form;
  const formId = form.providerFormId;

  const read = <T>(operation: () => Promise<T>) => withRetry(operation, deps.sleep ? { sleep: deps.sleep } : {});

  let resource: Awaited<ReturnType<GoogleFormsClient['getForm']>>;
  let metadata: Awaited<ReturnType<GoogleSheetsClient['getSpreadsheet']>>;
  try {
    // Reads are safe to retry.
    [resource, metadata] = await Promise.all([
      read(() => deps.google.getForm(token, formId)),
      read(() => deps.sheets.getSpreadsheet(token, sync.spreadsheetId)),
    ]);
  } catch (error) {
    return stop(classifyFailure(error));
  }

  // Found by numeric id, so renaming a tab changes nothing.
  const sheet = metadata.sheets.find(candidate => candidate.sheetId === sync.sheetId);
  if (!sheet) return stop({ code: 'worksheet_missing', permanent: true });
  const sheetTitle = sheet.title;

  if (sheetTitle !== sync.sheetTitle || metadata.title !== sync.spreadsheetTitle) {
    await deps.syncs.retitle(sync.id, { sheetTitle, spreadsheetTitle: metadata.title }).catch(() => {});
  }

  const questions = questionsOf(resource.items);
  const signature = headerSignature(questions);
  const expectedHeader = headerFor(questions);

  let state: Awaited<ReturnType<GoogleSheetsClient['readSheetState']>>;
  try {
    state = await read(() => deps.sheets.readSheetState(token, sync.spreadsheetId, sheetTitle));
  } catch (error) {
    return stop(classifyFailure(error));
  }

  const alreadyInSheet = new Set(state.responseIds);
  const sameRow = (a: string[], b: string[]) => a.length === b.length && a.every((cell, index) => b[index] === cell);
  const headerMatches = sameRow(state.header, expectedHeader);
  const previousHeader = (() => {
    try {
      const items = JSON.parse(sync.headerSignature ?? '[]');
      return Array.isArray(items) && items.every(item => item && typeof item.id === 'string' && typeof item.title === 'string')
        ? headerFor(items as Array<{ id: string; title: string }>)
        : null;
    } catch {
      return null;
    }
  })();

  // With data in it, a stale header would mislabel answers, so the sync stops.
  let wroteHeader = false;
  if (!headerMatches) {
    // A blank worksheet is a fresh destination waiting for its header; writing it is not an overwrite.
    const blank = alreadyInSheet.size === 0 && state.header.every(cell => cell.trim() === '');
    if (sync.destination === 'selected' && !blank) {
      // A worksheet Intake did not create is someone's own table. Never write over its header.
      const stillOurs = previousHeader !== null && sameRow(state.header, previousHeader);
      return stop({ code: stillOurs ? 'questions_changed' : 'worksheet_unsuitable', permanent: true });
    }
    if (alreadyInSheet.size > 0) return stop({ code: 'questions_changed', permanent: true });
    try {
      await deps.sheets.writeHeader(token, sync.spreadsheetId, sheetTitle, expectedHeader);
      wroteHeader = true;
    } catch (error) {
      return stop(classifyFailure(error));
    }
  }

  const since = sync.cursorLastSubmitted ? sync.cursorLastSubmitted.toISOString() : undefined;
  const present = new Set(alreadyInSheet);
  const pending: GoogleFormResponse[] = [];
  const reconciled: string[] = [];
  let considered: Date | null = null;
  let pageToken: string | undefined;
  let more = false;

  for (let page = 0; page < 20; page += 1) {
    let batch: Awaited<ReturnType<GoogleFormsClient['listResponses']>>;
    try {
      // eslint-disable-next-line no-await-in-loop
      batch = await read(() => deps.google.listResponses(token, formId, { pageSize, pageToken, since }));
    } catch (error) {
      return stop(classifyFailure(error));
    }
    let capped = false;
    for (const response of batch.responses) {
      if (present.has(response.responseId)) {
        considered = laterOf(considered, submittedAt(response));
        reconciled.push(response.responseId);
        continue;
      }
      if (pending.length >= maxRows) {
        // Say so when capped, or the scheduler thinks the form is done and leaves answers behind.
        capped = true;
        break;
      }
      present.add(response.responseId);
      pending.push(response);
    }
    pageToken = batch.nextPageToken ?? undefined;
    if (capped) {
      more = true;
      break;
    }
    if (!pageToken) break;
    if (pending.length >= maxRows) {
      more = true;
      break;
    }
  }

  // Never retried: on failure the cursor stays and the next run reconciles against the sheet.
  let written = 0;
  let syncedCount = sync.syncedCount;
  for (let index = 0; index < pending.length; index += rowsPerAppend) {
    const chunk = pending.slice(index, index + rowsPerAppend);
    const rows = chunk.map(response => responseCells(questions, response));
    try {
      await deps.sheets.appendRows(token, sync.spreadsheetId, sheetTitle, rows);
    } catch (error) {
      return stop(classifyFailure(error));
    }
    try {
      await deps.syncs.recordRows(sync.id, runId, chunk.map(response => response.responseId));
    } catch (error) {
      if (error instanceof StaleSyncRunError) throw error;
      // The rows are in the sheet; the next run sees and skips them.
      deps.onError?.('Sheet sync bookkeeping deferred');
      return stop({ code: 'internal_error', permanent: false });
    }
    written += chunk.length;
    for (const response of chunk) considered = laterOf(considered, submittedAt(response));
    syncedCount += chunk.length;
  }

  // Recording these keeps the visible count equal to the sheet. Idempotent.
  if (reconciled.length) {
    try {
      const added = await deps.syncs.recordRows(sync.id, runId, reconciled);
      syncedCount += added.length;
    } catch (error) {
      if (error instanceof StaleSyncRunError) throw error;
      deps.onError?.('Sheet sync reconciliation deferred');
    }
  }

  // The cursor moves only now, once everything up to it is in the sheet and recorded.
  const advanced = considered && (!sync.cursorLastSubmitted || considered.getTime() >= sync.cursorLastSubmitted.getTime())
    ? considered
    : null;
  const dueAt = new Date(now().getTime() + (more ? 0 : written > 0 ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS));

  try {
    await deps.syncs.finish(sync.id, runId, {
      status: more ? 'pending' : 'up_to_date',
      cursorLastSubmitted: advanced,
      nextSyncAt: dueAt,
      lastSyncedAt: now(),
      lastErrorCode: null,
      headerSignature: wroteHeader ? signature : undefined,
    });
  } catch (error) {
    if (error instanceof StaleSyncRunError) throw error;
    deps.onError?.('Sheet sync completion could not be recorded');
    return { outcome: 'deferred', written, syncedCount, errorCode: 'internal_error' };
  }

  return { outcome: more ? 'more' : 'up_to_date', written, syncedCount, errorCode: null };
}

// Bounded so a schedule does not discover the quota in production. The claimDue lease keeps
// instances apart.
export async function runDueSyncs(
  deps: SheetsSyncDeps & { claim: (runId: string) => Promise<SheetSyncRecord[]> },
  runId: string,
  options: { concurrency?: number } = {},
): Promise<{ claimed: number; written: number }> {
  const concurrency = Math.max(1, Math.min(5, options.concurrency ?? 2));
  const due = await deps.claim(runId);
  let written = 0;
  for (let index = 0; index < due.length; index += concurrency) {
    const slice = due.slice(index, index + concurrency);
    const results = await Promise.all(slice.map(async sync => {
      try {
        return await runSync(sync, runId, deps);
      } catch (error) {
        if (!(error instanceof StaleSyncRunError)) deps.onError?.('Sheet sync run failed');
        return null;
      }
    }));
    for (const result of results) written += result?.written ?? 0;
  }
  return { claimed: due.length, written };
}

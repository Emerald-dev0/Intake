import { createHash, randomUUID } from 'node:crypto';
import type { AiOperationType } from '../credits/entitlements.ts';
import { CreditError, type CreditService } from '../credits/service.ts';
import { newModelCallCollector, runWithModelCallCollector, summarizeModelCalls, type ModelCallCollector } from './usage-scope.ts';

/**
 * Users are charged once per usable result, even when the browser retries.
 *
 * The client-supplied operation key is never charged as-is. The key that reaches the credit
 * ledger is derived from the user, the operation type, the client key and a hash of the request
 * content, so one paid key only ever covers that exact operation: reusing it for different
 * content, a different type or another account is a new operation and is charged as one. The
 * ledger's unique index on (user, operation key, bucket) is what makes the binding durable.
 */

export type OperationOutcome<T> =
  | { kind: 'usable'; value: T; cost: number }
  | { kind: 'no_result'; value: T };

export interface OperationRun<T> {
  userId: string;
  operationType: AiOperationType;
  operationKey: string;
  /** Hash of everything that defines this request, from `hashOperationRequest`. */
  requestHash: string;
  /** Cheapest this operation can be, checked before any model call. Defaults to 1. */
  minimumCost?: number;
  execute: () => Promise<OperationOutcome<T>>;
  now?: Date;
}

export interface OperationCharge {
  status: 'not_charged' | 'charged' | 'already_charged';
  cost: number;
  balance: unknown;
}

export type OperationResult<T> =
  | { ok: true; value: T; charge: OperationCharge }
  | { ok: false; error: unknown };

export interface AiOperationRunner {
  run<T>(input: OperationRun<T>): Promise<OperationResult<T>>;
  operationKey(candidate: unknown): string;
}

export interface AiOperationRunnerOptions {
  credits: CreditService;
  now?: () => Date;
  newId?: () => string;
  log?: (event: string, fields: Record<string, unknown>) => void;
  onError?: (label: string, error: unknown) => void;
}

/** A replay that does not match the charge it points at. The result is withheld, never given away. */
export class OperationKeyConflictError extends Error {
  readonly code = 'operation_key_conflict' as const;
  constructor() {
    super('This request was already charged at a different price. Start it again so it is charged correctly.');
    this.name = 'OperationKeyConflictError';
  }
}

const OPERATION_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const REQUEST_HASH = /^[a-f0-9]{32,128}$/;

function stableText(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableText).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableText(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Content binding for an operation key. Only the hash is kept; the request itself is not stored. */
export function hashOperationRequest(value: unknown): string {
  return createHash('sha256').update(stableText(value)).digest('hex');
}

function boundOperationKey(input: { userId: string; operationType: AiOperationType; operationKey: string; requestHash: string }): string {
  const digest = createHash('sha256')
    .update(stableText([input.userId, input.operationType, input.operationKey, input.requestHash]))
    .digest('hex');
  return `op_${digest.slice(0, 61)}`;
}

function errorCategory(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[a-z0-9_]{2,40}$/.test(code)) return code;
  return error instanceof Error ? 'internal_error' : null;
}

export function createAiOperationRunner(options: AiOperationRunnerOptions): AiOperationRunner {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const log = options.log ?? (() => undefined);
  const report = options.onError ?? (() => undefined);

  async function record(input: {
    userId: string;
    operationType: AiOperationType;
    operationKey: string;
    collector: ModelCallCollector;
    outcome: 'succeeded' | 'failed' | 'no_result';
    category: string | null;
    creditCost: number;
    durationMs: number;
  }): Promise<void> {
    const summary = summarizeModelCalls(input.collector.calls);
    try {
      await options.credits.recordUsage({
        userId: input.userId,
        operationKey: input.operationKey,
        operationType: input.operationType,
        provider: summary.provider ?? 'none',
        model: summary.model,
        inputTokens: summary.inputTokens,
        outputTokens: summary.outputTokens,
        totalTokens: summary.totalTokens,
        latencyMs: input.durationMs,
        outcome: input.outcome,
        errorCategory: input.category ?? summary.errorCategory,
        creditCost: input.creditCost,
        operationId: newId(),
      });
    } catch (error) {
      // Accounting must never fail a request that already succeeded.
      report('AI usage recording failed', error);
    }
  }

  return {
    operationKey(candidate: unknown): string {
      return typeof candidate === 'string' && OPERATION_KEY.test(candidate) ? candidate : newId();
    },
    async run<T>(input: OperationRun<T>): Promise<OperationResult<T>> {
      const started = performance.now();
      const at = input.now ?? now();
      // Fail closed: without a content hash the key cannot be bound, so nothing runs or charges.
      if (typeof input.requestHash !== 'string' || !REQUEST_HASH.test(input.requestHash)) {
        return { ok: false, error: new OperationKeyConflictError() };
      }
      const operationKey = boundOperationKey(input);
      const collector = newModelCallCollector();
      const base = { userId: input.userId, operationType: input.operationType, operationKey, collector };
      // Only avoids paying for a doomed model call. The real charge happens after a usable result,
      // at its actual cost, and callers that persist anything do so only after this returns ok.
      try {
        await options.credits.assertCanAfford(input.userId, input.minimumCost ?? 1, at);
      } catch (error) {
        return { ok: false, error };
      }
      let outcome: OperationOutcome<T>;
      try {
        outcome = await runWithModelCallCollector(collector, input.execute);
      } catch (error) {
        await record({ ...base, outcome: 'failed', category: errorCategory(error), creditCost: 0, durationMs: Math.round(performance.now() - started) });
        return { ok: false, error };
      }
      if (outcome.kind === 'no_result') {
        await record({ ...base, outcome: 'no_result', category: null, creditCost: 0, durationMs: Math.round(performance.now() - started) });
        return { ok: true, value: outcome.value, charge: { status: 'not_charged', cost: 0, balance: null } };
      }
      let charge;
      try {
        charge = await options.credits.charge({ userId: input.userId, operationType: input.operationType, operationKey, cost: outcome.cost, now: at });
      } catch (error) {
        // No charge, no result: the model work is discarded rather than given away.
        await record({ ...base, outcome: 'failed', category: error instanceof CreditError ? error.code : 'storage_unavailable', creditCost: 0, durationMs: Math.round(performance.now() - started) });
        return { ok: false, error };
      }
      // The original charge is the sum across buckets; `charge.cost` alone can understate it.
      const chargedCost = charge.breakdown.daily + charge.breakdown.monthly + charge.breakdown.subscription
        + charge.breakdown.purchased + charge.breakdown.promotion;
      if (charge.status === 'already_charged' && chargedCost !== outcome.cost) {
        // Same key, same content, but the result now prices differently from what was paid.
        // Withhold it rather than hand over a bigger result at the old price.
        // No usage record: it would overwrite the original charged operation's row.
        return { ok: false, error: new OperationKeyConflictError() };
      }
      await record({ ...base, outcome: 'succeeded', category: null, creditCost: chargedCost, durationMs: Math.round(performance.now() - started) });
      log('credits.charged', { userId: input.userId, operationType: input.operationType, cost: chargedCost, status: charge.status });
      // `charge` is never 'insufficient_credits' here: the service throws instead.
      const status: OperationCharge['status'] = charge.status === 'already_charged' ? 'already_charged' : 'charged';
      return { ok: true, value: outcome.value, charge: { status, cost: chargedCost, balance: charge.balance } };
    },
  };
}

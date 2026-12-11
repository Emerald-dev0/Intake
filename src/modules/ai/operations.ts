import { randomUUID } from 'node:crypto';
import type { AiOperationType } from '../credits/entitlements.ts';
import { CreditError, type CreditService } from '../credits/service.ts';
import { newModelCallCollector, runWithModelCallCollector, summarizeModelCalls, type ModelCallCollector } from './usage-scope.ts';

/** Users are charged once per usable result, even when the browser retries. */

export type OperationOutcome<T> =
  | { kind: 'usable'; value: T; cost: number }
  | { kind: 'no_result'; value: T };

export interface OperationRun<T> {
  userId: string;
  operationType: AiOperationType;
  operationKey: string;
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

const OPERATION_KEY = /^[A-Za-z0-9_-]{8,64}$/;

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
      const collector = newModelCallCollector();
      const base = { userId: input.userId, operationType: input.operationType, operationKey: input.operationKey, collector };
      // Only avoids paying for a doomed model call. The real charge happens after a usable result.
      try {
        await options.credits.assertCanAfford(input.userId, 1, at);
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
        charge = await options.credits.charge({ userId: input.userId, operationType: input.operationType, operationKey: input.operationKey, cost: outcome.cost, now: at });
      } catch (error) {
        // No charge, no result: the model work is discarded rather than given away.
        await record({ ...base, outcome: 'failed', category: error instanceof CreditError ? error.code : 'storage_unavailable', creditCost: 0, durationMs: Math.round(performance.now() - started) });
        return { ok: false, error };
      }
      await record({ ...base, outcome: 'succeeded', category: null, creditCost: charge.cost, durationMs: Math.round(performance.now() - started) });
      log('credits.charged', { userId: input.userId, operationType: input.operationType, cost: charge.cost, status: charge.status });
      // `charge` is never 'insufficient_credits' here: the service throws instead.
      const status: OperationCharge['status'] = charge.status === 'already_charged' ? 'already_charged' : 'charged';
      return { ok: true, value: outcome.value, charge: { status, cost: charge.cost, balance: charge.balance } };
    },
  };
}

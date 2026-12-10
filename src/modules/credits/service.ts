import { randomUUID } from 'node:crypto';
import {
  isProActive, toPublicBalance, type AiOperationType, type CreditBalance, type Entitlement, type PlanId, type SubscriptionStatus,
} from './entitlements.ts';
import type { ChargeRequest, ConsumeResult, CreditStore, UsageRecord } from './ledger.ts';

/** The only place that charges a user. Never trusts a client-supplied user id, plan, balance, price or operation type. */

export class CreditError extends Error {
  readonly code: 'insufficient_credits' | 'storage_unavailable';
  constructor(code: 'insufficient_credits' | 'storage_unavailable', message: string) {
    super(message);
    this.code = code;
    this.name = 'CreditError';
  }
}

export interface ChargeOutcome {
  status: ConsumeResult['status'];
  cost: number;
  breakdown: { daily: number; monthly: number };
  balance: CreditBalance;
}

export interface CreditService {
  balance(userId: string, now?: Date): Promise<CreditBalance>;
  entitlement(userId: string): Promise<Entitlement>;
  assertCanAfford(userId: string, minimumCost?: number, now?: Date): Promise<void>;
  /** Replaying the same operation key never charges twice. */
  charge(input: { userId: string; operationType: AiOperationType; operationKey: string; cost: number; now?: Date }): Promise<ChargeOutcome>;
  recordUsage(record: UsageRecord): Promise<void>;
  setPlan(userId: string, input: { plan: PlanId; subscriptionStatus: SubscriptionStatus; periodStart?: Date | null; periodEnd?: Date | null }): Promise<Entitlement>;
}

export interface CreditServiceOptions {
  store: CreditStore;
  now?: () => Date;
  newId?: () => string;
  onError?: (label: string, error: unknown) => void;
  /** At most once per account per UTC day. Best-effort: it never changes or blocks a charge. */
  onLowBalance?: (input: { userId: string; remaining: number; nextDailyReset: Date | string }) => void;
}

export const LOW_CREDIT_FRACTION = 0.2;

const INSUFFICIENT = 'You do not have enough credits for this operation. Daily credits reset soon; Pro adds a monthly reserve.';

export function createCreditService(options: CreditServiceOptions): CreditService {
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const report = options.onError ?? (() => undefined);

  async function settled<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      // Refuse rather than charge incorrectly or give the operation away.
      report('Credit storage failed', error);
      throw new CreditError('storage_unavailable', 'Intake cannot check your credits right now. Nothing was charged and nothing was created. Try again shortly.');
    }
  }

  return {
    async balance(userId, at = now()) {
      const entitlement = await settled(() => options.store.ensureEntitlement(userId));
      await settled(() => options.store.ensureGrants(entitlement, at));
      const buckets = await settled(() => options.store.balances(entitlement, at));
      return toPublicBalance(entitlement, buckets, at);
    },
    async entitlement(userId) {
      return settled(() => options.store.ensureEntitlement(userId));
    },
    async assertCanAfford(userId, minimumCost = 1, at = now()) {
      const entitlement = await settled(() => options.store.ensureEntitlement(userId));
      await settled(() => options.store.ensureGrants(entitlement, at));
      const buckets = await settled(() => options.store.balances(entitlement, at));
      // Includes the Pro subscription reserve, as the browser's monthly total does.
      if ((buckets.daily ?? 0) + (buckets.monthly ?? 0) + (buckets.subscription ?? 0) < minimumCost) throw new CreditError('insufficient_credits', INSUFFICIENT);
    },
    async charge(input) {
      if (!Number.isSafeInteger(input.cost) || input.cost < 1) throw new Error('Invalid credit cost');
      const request: ChargeRequest = { userId: input.userId, operationKey: input.operationKey, operationType: input.operationType, cost: input.cost, now: input.now ?? now() };
      const result = await settled(() => options.store.consume(request));
      if (result.status === 'insufficient_credits') throw new CreditError('insufficient_credits', INSUFFICIENT);
      const balance = toPublicBalance(result.entitlement, result.balances, request.now);
      // A notice, not a gate: the charge already happened.
      if (options.onLowBalance && balance.availableCredits <= Math.max(1, Math.ceil(balance.dailyLimit * LOW_CREDIT_FRACTION))) {
        try {
          options.onLowBalance({ userId: input.userId, remaining: balance.availableCredits, nextDailyReset: balance.nextDailyReset });
        } catch (error) {
          report('Low-credit notification failed', error);
        }
      }
      return {
        status: result.status,
        cost: result.cost,
        breakdown: result.breakdown,
        balance,
      };
    },
    async recordUsage(record) {
      try {
        await options.store.recordUsage({ ...record, operationId: newId() });
      } catch (error) {
        // Must not fail a request that already succeeded.
        report('AI usage recording failed', error);
      }
    },
    async setPlan(userId, input) {
      return settled(() => options.store.setPlan(userId, {
        plan: input.plan,
        subscriptionStatus: input.subscriptionStatus,
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
      }));
    },
  };
}

export { isProActive };

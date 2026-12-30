/** No code may branch on `plan === 'pro'`. Ask this module, so entitlements change in one place. */

import { PLAN_CATALOG, PLAN_IDS, isPlanId, type PlanId } from '../../shared/plans.ts';
import { effectiveDailyCredits } from '../plans/settings.ts';
export { PLAN_IDS, isPlanId };
export type { PlanId };

export const DEFAULT_PLAN: PlanId = 'free';

export const SUBSCRIPTION_STATUSES = ['none', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface PlanDefinition {
  id: PlanId;
  /** Per UTC day. Never rolls over. */
  dailyCredits: number;
  monthlyCredits: number;
  subscriptionCredits: number;
  label: string;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: PLAN_CATALOG.free.id,
    dailyCredits: PLAN_CATALOG.free.dailyCredits,
    monthlyCredits: PLAN_CATALOG.free.monthlyCredits,
    subscriptionCredits: 0,
    label: PLAN_CATALOG.free.label,
  },
  pro: {
    id: PLAN_CATALOG.pro.id,
    dailyCredits: PLAN_CATALOG.pro.dailyCredits,
    monthlyCredits: PLAN_CATALOG.pro.monthlyCredits,
    subscriptionCredits: PLAN_CATALOG.pro.monthlyCredits,
    label: PLAN_CATALOG.pro.label,
  },
};

export function usesLegacyMonthlyBucket(plan: PlanId): boolean {
  const def = planDefinition(plan);
  return def.monthlyCredits > 0 && def.subscriptionCredits === 0;
}

export function planDefinition(plan: PlanId): PlanDefinition {
  // Only daily allowances honour admin overrides. Without a saved row this returns the code constants.
  const base = PLANS[plan];
  return { ...base, dailyCredits: effectiveDailyCredits(plan) };
}

export interface Entitlement {
  userId: string;
  plan: PlanId;
  subscriptionStatus: SubscriptionStatus;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
}

export const CREDIT_BUCKETS = ['daily', 'monthly', 'subscription', 'purchased', 'promotion'] as const;
export type CreditBucket = (typeof CREDIT_BUCKETS)[number];

export const SPENDABLE_BUCKETS = ['daily', 'subscription', 'monthly', 'purchased', 'promotion'] as const;
export type SpendableBucket = (typeof SPENDABLE_BUCKETS)[number];

/** Order matters: daily credits expire first, purchased credits never expire. */
export const BUCKET_PRIORITY: readonly CreditBucket[] = ['daily', 'subscription', 'monthly', 'purchased', 'promotion'];

export const OPERATION_TYPES = ['form_create', 'form_edit', 'form_revise', 'dev_insights'] as const;
export type AiOperationType = (typeof OPERATION_TYPES)[number];

export function isOperationType(value: unknown): value is AiOperationType {
  return typeof value === 'string' && (OPERATION_TYPES as readonly string[]).includes(value);
}

const DAY_MS = 86_400_000;

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function utcMonthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

/** Security: the server decides the UTC day, never the browser clock. */
export function dailyPeriodKey(now: Date): string {
  return utcDayKey(now);
}

export function nextDailyReset(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
}

/** The key never changes for an existing period, so a grant happens only once. */
export function monthlyPeriodKey(entitlement: Pick<Entitlement, 'currentPeriodStart'>, now: Date): string {
  return entitlement.currentPeriodStart ? utcMonthKey(entitlement.currentPeriodStart) : utcMonthKey(now);
}

export function nextMonthlyReset(entitlement: Pick<Entitlement, 'currentPeriodEnd'>, now: Date): Date {
  if (entitlement.currentPeriodEnd && entitlement.currentPeriodEnd.getTime() > now.getTime()) return entitlement.currentPeriodEnd;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
}

export function grantCredits(plan: PlanId, bucket: CreditBucket): number {
  const definition = planDefinition(plan);
  switch (bucket) {
    case 'daily': return definition.dailyCredits;
    case 'subscription': return definition.subscriptionCredits;
    case 'monthly': return definition.monthlyCredits;
    default: return 0;
  }
}

export function bucketEnabled(plan: PlanId, bucket: CreditBucket): boolean {
  return grantCredits(plan, bucket) > 0;
}

/** Downgrading must not leave a spendable reserve. History is kept but stops counting. */
export function applyPlanBuckets(plan: PlanId, buckets: Record<CreditBucket, number>): Record<CreditBucket, number> {
  return {
    daily: bucketEnabled(plan, 'daily') ? (buckets.daily ?? 0) : 0,
    monthly: bucketEnabled(plan, 'monthly') ? (buckets.monthly ?? 0) : 0,
    subscription: bucketEnabled(plan, 'subscription') ? (buckets.subscription ?? 0) : 0,
    // A refund can take the raw purchased sum below zero once credits were spent; the
    // spendable balance never goes below zero, and later grants offset the remainder.
    purchased: Math.max(0, buckets.purchased ?? 0),
    promotion: Math.max(0, buckets.promotion ?? 0),
  };
}

/** Purchased and promotion credits never expire, so they are not keyed by calendar month. */
export const PURCHASED_PERIOD_KEY = 'purchased';
export const PROMOTION_PERIOD_KEY = 'promotion';

export function periodKeyFor(bucket: CreditBucket, entitlement: Entitlement, now: Date): string {
  if (bucket === 'daily') return dailyPeriodKey(now);
  if (bucket === 'purchased') return PURCHASED_PERIOD_KEY;
  if (bucket === 'promotion') return PROMOTION_PERIOD_KEY;
  return monthlyPeriodKey(entitlement, now);
}

/**
 * The plan a user actually gets right now. A stored Pro row stops counting when the
 * subscription is past due or canceled, or when its period has ended, even if no
 * webhook or expiry job has run yet. Status 'none' with Pro is a comped account with
 * no billing record, so it stays Pro until a period end says otherwise.
 */
export function effectiveEntitlement(entitlement: Entitlement, now: Date): Entitlement {
  if (entitlement.plan !== 'pro') return entitlement;
  if (entitlement.subscriptionStatus === 'past_due' || entitlement.subscriptionStatus === 'canceled') {
    return { ...entitlement, plan: 'free' };
  }
  if (entitlement.currentPeriodEnd && entitlement.currentPeriodEnd.getTime() <= now.getTime()) {
    return { ...entitlement, plan: 'free', subscriptionStatus: 'canceled' };
  }
  return entitlement;
}

/** What the browser may see: no tokens, no ledger internals. */
export interface CreditBalance {
  plan: PlanId;
  subscriptionStatus: SubscriptionStatus;
  availableCredits: number;
  dailyRemaining: number;
  dailyLimit: number;
  monthlyRemaining: number;
  monthlyLimit: number;
  nextDailyReset: string;
  nextMonthlyReset: string;
}

export function toPublicBalance(storedEntitlement: Entitlement, buckets: Record<CreditBucket, number>, now: Date): CreditBalance {
  const entitlement = effectiveEntitlement(storedEntitlement, now);
  const dailyRemaining = Math.max(0, buckets.daily ?? 0);
  // Combined to keep the frontend contract stable.
  const subscriptionRemaining = Math.max(0, buckets.subscription ?? 0);
  const legacyMonthlyRemaining = Math.max(0, buckets.monthly ?? 0);
  const monthlyRemaining = subscriptionRemaining + legacyMonthlyRemaining;
  const purchasedRemaining = Math.max(0, buckets.purchased ?? 0);
  const promotionRemaining = Math.max(0, buckets.promotion ?? 0);
  const definition = planDefinition(entitlement.plan);
  const monthlyLimit = definition.subscriptionCredits || definition.monthlyCredits;
  return {
    plan: entitlement.plan,
    subscriptionStatus: entitlement.subscriptionStatus,
    availableCredits: dailyRemaining + monthlyRemaining + purchasedRemaining + promotionRemaining,
    dailyRemaining,
    dailyLimit: definition.dailyCredits,
    monthlyRemaining,
    monthlyLimit,
    nextDailyReset: nextDailyReset(now).toISOString(),
    nextMonthlyReset: nextMonthlyReset(entitlement, now).toISOString(),
  };
}

export function isProActive(
  entitlement: Pick<Entitlement, 'plan' | 'subscriptionStatus'> & Partial<Pick<Entitlement, 'currentPeriodStart' | 'currentPeriodEnd'>>,
  now: Date = new Date(),
): boolean {
  const effective = effectiveEntitlement({
    userId: '', plan: entitlement.plan, subscriptionStatus: entitlement.subscriptionStatus,
    currentPeriodStart: entitlement.currentPeriodStart ?? null, currentPeriodEnd: entitlement.currentPeriodEnd ?? null,
  }, now);
  return effective.plan === 'pro';
}

export function dayLengthMs(): number {
  return DAY_MS;
}

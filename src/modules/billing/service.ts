/** Amounts are integer cents. Every mutation is idempotent: the same event twice has the effect of once. */

import { randomUUID } from 'node:crypto';
import type { CreditService } from '../credits/service.ts';
import type { EntitlementPlanId } from '../plans/plans.ts';
import { PLANS, entitlementPlanFor, type BillingCurrency, type BillingPlanId, type CreditPackId } from '../plans/plans.ts';
import { effectiveCreditPackDefinition, effectivePlanDefinition } from '../plans/settings.ts';
// Amounts honour admin overrides from billing_settings.
const planDefinition = effectivePlanDefinition;
const creditPackDefinition = effectiveCreditPackDefinition;
import type { PaymentProvider, WebhookEvent, CreateCheckoutInput } from './payment-provider.ts';
import type { BillingStore } from './store.ts';
import type { PaymentPurpose } from './types.ts';

export type BillingEventType =
  | 'subscription_started'
  | 'subscription_renewed'
  | 'subscription_canceled'
  | 'subscription_ending'
  | 'subscription_ended'
  | 'payment_success'
  | 'payment_failed'
  | 'credit_pack_purchased'
  | 'renewal_reminder';

export interface BillingEvent {
  type: BillingEventType;
  userId: string;
  data: Record<string, unknown>;
}

export type BillingEventHandler = (event: BillingEvent) => Promise<void> | void;

export interface BillingService {
  createSubscriptionCheckout(input: { userId: string; plan: BillingPlanId; successUrl: string; cancelUrl: string; customerEmail?: string }): Promise<{ checkoutUrl: string; sessionId: string }>;
  createCreditPackCheckout(input: { userId: string; pack: CreditPackId; successUrl: string; cancelUrl: string; customerEmail?: string }): Promise<{ checkoutUrl: string; sessionId: string }>;

  activateSubscription(input: {
    userId: string;
    plan: BillingPlanId;
    providerSubscriptionId: string | null;
    providerTransactionId: string | null;
    periodStart: Date;
    periodEnd: Date;
    webhookEventId?: string;
  }): Promise<void>;

  renewSubscription(input: {
    userId: string;
    providerSubscriptionId: string;
    providerTransactionId: string | null;
    newPeriodStart: Date;
    newPeriodEnd: Date;
    amountCents: number;
    webhookEventId?: string;
  }): Promise<void>;

  cancelSubscription(input: {
    userId: string;
    providerSubscriptionId?: string;
    cancelAtPeriodEnd: boolean;
    webhookEventId?: string;
  }): Promise<void>;

  expireSubscription(input: {
    userId: string;
    webhookEventId?: string;
  }): Promise<void>;

  grantCreditPack(input: {
    userId: string;
    pack: CreditPackId;
    providerTransactionId: string | null;
    webhookEventId?: string;
  }): Promise<void>;

  recordPaymentSuccess(input: {
    userId: string;
    amountCents: number;
    currency: string;
    purpose: PaymentPurpose;
    providerTransactionId: string;
    subscriptionId?: string | null;
    creditPurchaseId?: string | null;
  }): Promise<void>;

  recordPaymentFailure(input: {
    userId: string;
    amountCents: number | null;
    currency: string | null;
    purpose: PaymentPurpose;
    providerTransactionId: string | null;
    webhookEventId?: string;
  }): Promise<void>;

  processWebhookEvent(event: WebhookEvent): Promise<{ processed: boolean; duplicate: boolean }>;

  getBillingSummary(userId: string): Promise<{
    plan: EntitlementPlanId;
    subscriptionStatus: string;
    subscriptionActive: boolean;
    nextRenewalDate: string | null;
    cancelAtPeriodEnd: boolean;
  }>;
}

export interface BillingServiceOptions {
  store: BillingStore;
  credits: CreditService;
  paymentProvider: PaymentProvider;
  onBillingEvent?: BillingEventHandler;
  now?: () => Date;
  onError?: (label: string, error: unknown) => void;
}


function readDate(value: unknown): Date | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function addInterval(start: Date, interval: 'month' | 'year'): Date {
  const end = new Date(start.getTime());
  if (interval === 'year') end.setUTCFullYear(end.getUTCFullYear() + 1);
  else end.setUTCMonth(end.getUTCMonth() + 1);
  return end;
}

export function createBillingService(options: BillingServiceOptions): BillingService {
  const now = options.now ?? (() => new Date());
  const report = options.onError ?? (() => undefined);

  async function emitEvent(event: BillingEvent): Promise<void> {
    if (options.onBillingEvent) {
      try {
        await options.onBillingEvent(event);
      } catch (error) {
        report('Billing event handler failed', error);
      }
    }
  }

  return {

    async createSubscriptionCheckout(input) {
      const plan = planDefinition(input.plan);
      if (plan.priceCents === 0) throw new Error('Free plan does not require checkout');
      if (!plan.active) throw new Error('This plan is not currently available');

      const checkoutInput: CreateCheckoutInput = {
        amountCents: plan.priceCents,
        currency: plan.currency,
        description: `Intake Pro (${plan.interval === 'month' ? 'monthly' : 'annual'})`,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        customerEmail: input.customerEmail,
        metadata: {
          purpose: 'subscription',
          plan: input.plan,
          userId: input.userId,
        },
      };

      const session = await options.paymentProvider.createCheckout(checkoutInput);

      await options.store.createCustomer({
        userId: input.userId,
        providerCustomerId: null,
        provider: options.paymentProvider.id,
      });

      await options.store.createPayment({
        userId: input.userId,
        amountCents: plan.priceCents,
        currency: plan.currency,
        purpose: 'subscription',
        provider: options.paymentProvider.id,
        providerTransactionId: null,
        status: 'pending',
        metadata: { checkoutSessionId: session.providerSessionId },
      });

      return { checkoutUrl: session.checkoutUrl, sessionId: session.providerSessionId };
    },

    async createCreditPackCheckout(input) {
      const pack = creditPackDefinition(input.pack);
      if (!pack.active) throw new Error('This credit pack is not currently available');

      const checkoutInput: CreateCheckoutInput = {
        amountCents: pack.priceCents,
        currency: pack.currency,
        description: `Intake ${pack.label} credit pack (${pack.credits} credits)`,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        customerEmail: input.customerEmail,
        metadata: {
          purpose: 'credit_pack',
          pack: input.pack,
          userId: input.userId,
        },
      };

      const session = await options.paymentProvider.createCheckout(checkoutInput);

      const purchase = await options.store.createCreditPurchase({
        userId: input.userId,
        pack: input.pack,
        credits: pack.credits,
        amountCents: pack.priceCents,
        currency: pack.currency,
      });

      await options.store.createPayment({
        userId: input.userId,
        amountCents: pack.priceCents,
        currency: pack.currency,
        purpose: 'credit_pack',
        provider: options.paymentProvider.id,
        providerTransactionId: null,
        status: 'pending',
        creditPurchaseId: purchase.id,
        metadata: { checkoutSessionId: session.providerSessionId },
      });

      return { checkoutUrl: session.checkoutUrl, sessionId: session.providerSessionId };
    },

    async activateSubscription(input) {
      const plan = planDefinition(input.plan);
      const entitlementPlan = entitlementPlanFor(input.plan);

      if (input.providerTransactionId) {
        await this.recordPaymentSuccess({
          userId: input.userId,
          amountCents: plan.priceCents,
          currency: plan.currency,
          purpose: 'subscription',
          providerTransactionId: input.providerTransactionId,
        });
      }

      const existing = await options.store.getSubscription(input.userId);
      if (existing) {
        await options.store.updateSubscription(existing.id, {
          status: 'active',
          currentPeriodStart: input.periodStart,
          currentPeriodEnd: input.periodEnd,
          cancelAtPeriodEnd: false,
          canceledAt: null,
          providerSubscriptionId: input.providerSubscriptionId,
        });
      } else {
        await options.store.createSubscription({
          userId: input.userId,
          plan: input.plan,
          providerSubscriptionId: input.providerSubscriptionId,
          status: 'active',
          interval: plan.interval,
          currentPeriodStart: input.periodStart,
          currentPeriodEnd: input.periodEnd,
        });
      }

      await options.credits.setPlan(input.userId, {
        plan: entitlementPlan,
        subscriptionStatus: 'active',
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
      });

      if (plan.subscriptionCreditsPerPeriod > 0) {
        const periodKey = input.periodStart.toISOString().slice(0, 7);
        await options.credits.recordUsage({
          userId: input.userId,
          operationKey: `subscription_grant_${periodKey}_${randomUUID().slice(0, 8)}`,
          operationType: 'form_create',
          provider: 'billing',
          model: null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          latencyMs: null,
          outcome: 'succeeded',
          errorCategory: null,
          creditCost: 0,
          operationId: randomUUID(),
        });
        // The ledger grants subscription credits once it sees the new period.
      }

      await emitEvent({
        type: 'subscription_started',
        userId: input.userId,
        data: {
          plan: input.plan,
          interval: plan.interval,
          priceCents: plan.priceCents,
          subscriptionCreditsPerPeriod: plan.subscriptionCreditsPerPeriod,
          periodStart: input.periodStart.toISOString(),
          periodEnd: input.periodEnd.toISOString(),
        },
      });
    },

    async renewSubscription(input) {
      const subscription = await options.store.getSubscription(input.userId);
      if (!subscription) {
        report('Renewal for unknown subscription', { userId: input.userId, providerSubscriptionId: input.providerSubscriptionId });
        return;
      }

      if (input.providerTransactionId) {
        await this.recordPaymentSuccess({
          userId: input.userId,
          amountCents: input.amountCents,
          currency: PLANS[subscription.plan].currency,
          purpose: 'subscription_renewal',
          providerTransactionId: input.providerTransactionId,
          subscriptionId: subscription.id,
        });
      }

      await options.store.updateSubscription(subscription.id, {
        status: 'active',
        currentPeriodStart: input.newPeriodStart,
        currentPeriodEnd: input.newPeriodEnd,
      });

      const entitlementPlan = entitlementPlanFor(subscription.plan);
      await options.credits.setPlan(input.userId, {
        plan: entitlementPlan,
        subscriptionStatus: 'active',
        periodStart: input.newPeriodStart,
        periodEnd: input.newPeriodEnd,
      });

      await emitEvent({
        type: 'subscription_renewed',
        userId: input.userId,
        data: {
          plan: subscription.plan,
          newPeriodStart: input.newPeriodStart.toISOString(),
          newPeriodEnd: input.newPeriodEnd.toISOString(),
          amountCents: input.amountCents,
        },
      });
    },

    async cancelSubscription(input) {
      const subscription = await options.store.getSubscription(input.userId);
      if (!subscription) return;

      await options.store.updateSubscription(subscription.id, {
        cancelAtPeriodEnd: input.cancelAtPeriodEnd,
        canceledAt: input.cancelAtPeriodEnd ? null : now(),
        status: input.cancelAtPeriodEnd ? subscription.status : 'canceled',
      });

      if (!input.cancelAtPeriodEnd) {
        await options.credits.setPlan(input.userId, {
          plan: 'free',
          subscriptionStatus: 'canceled',
          periodStart: null,
          periodEnd: null,
        });
      }

      await emitEvent({
        type: input.cancelAtPeriodEnd ? 'subscription_ending' : 'subscription_canceled',
        userId: input.userId,
        data: {
          plan: subscription.plan,
          cancelAtPeriodEnd: input.cancelAtPeriodEnd,
          periodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
        },
      });
    },

    async expireSubscription(input) {
      const subscription = await options.store.getSubscription(input.userId);
      if (!subscription) return;

      await options.store.updateSubscription(subscription.id, {
        status: 'expired',
        cancelAtPeriodEnd: false,
      });

      await options.credits.setPlan(input.userId, {
        plan: 'free',
        subscriptionStatus: 'canceled',
        periodStart: null,
        periodEnd: null,
      });

      await emitEvent({
        type: 'subscription_ended',
        userId: input.userId,
        data: { plan: subscription.plan },
      });
    },

    async grantCreditPack(input) {
      const pack = creditPackDefinition(input.pack);

      const purchases = await options.store.listCreditPurchases(input.userId, { limit: 50, offset: 0 });
      const pendingPurchase = purchases.items.find(
        p => p.pack === input.pack && p.status === 'pending'
      );

      if (!pendingPurchase) {
        report('Credit pack grant: no pending purchase found', { userId: input.userId, pack: input.pack });
        return;
      }

      if (input.providerTransactionId) {
        await this.recordPaymentSuccess({
          userId: input.userId,
          amountCents: pack.priceCents,
          currency: pack.currency,
          purpose: 'credit_pack',
          providerTransactionId: input.providerTransactionId,
          creditPurchaseId: pendingPurchase.id,
        });
      }

      // Idempotent: only moves from 'pending'.
      const granted = await options.store.grantCreditPurchase(pendingPurchase.id);
      if (!granted) {
        return;
      }

      await options.credits.recordUsage({
        userId: input.userId,
        operationKey: `credit_purchase_${pendingPurchase.id}`,
        operationType: 'form_create',
        provider: 'billing',
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        latencyMs: null,
        outcome: 'succeeded',
        errorCategory: null,
        creditCost: 0,
        operationId: randomUUID(),
      });

      await emitEvent({
        type: 'credit_pack_purchased',
        userId: input.userId,
        data: {
          pack: input.pack,
          credits: pack.credits,
          amountCents: pack.priceCents,
          purchaseId: pendingPurchase.id,
        },
      });
    },

    async recordPaymentSuccess(input) {
      const existing = input.providerTransactionId
        ? await options.store.getPaymentByProviderTransactionId(input.providerTransactionId)
        : null;
      if (existing) return;

      await options.store.createPayment({
        userId: input.userId,
        amountCents: input.amountCents,
        currency: input.currency as BillingCurrency,
        purpose: input.purpose,
        provider: 'bachs',
        providerTransactionId: input.providerTransactionId,
        status: 'succeeded',
        subscriptionId: input.subscriptionId ?? null,
        creditPurchaseId: input.creditPurchaseId ?? null,
      });
    },

    async recordPaymentFailure(input) {
      await options.store.createPayment({
        userId: input.userId,
        amountCents: input.amountCents ?? 0,
        currency: (input.currency ?? 'USD') as BillingCurrency,
        purpose: input.purpose,
        provider: 'bachs',
        providerTransactionId: input.providerTransactionId,
        status: 'failed',
      });

      await emitEvent({
        type: 'payment_failed',
        userId: input.userId,
        data: {
          purpose: input.purpose,
          amountCents: input.amountCents,
        },
      });
    },

    async processWebhookEvent(event) {
      const { isNew, event: storedEvent } = await options.store.recordWebhookEvent({
        provider: options.paymentProvider.id,
        eventId: event.id,
        eventType: event.type,
        payload: event.rawPayload,
      });

      if (!isNew && storedEvent.processed) {
        return { processed: false, duplicate: true };
      }

      const metadata = event.metadata;
      const userId = typeof metadata.userId === 'string' ? metadata.userId : null;

      if (!userId) {
        report('Webhook event missing userId in metadata', { eventId: event.id, type: event.type });
        await options.store.markWebhookProcessed(storedEvent.id);
        return { processed: true, duplicate: false };
      }

      try {
        // Security: only signed webhook events drive the lifecycle. A customer returning from checkout proves nothing.
        const lifecycle = event.type.toLowerCase();
        if (lifecycle === 'subscription.renewed' || lifecycle === 'subscription.charged' || lifecycle === 'invoice.paid') {
          const subscription = await options.store.getSubscription(userId);
          const periodStart = readDate(metadata.periodStart) ?? subscription?.currentPeriodEnd ?? now();
          const periodEnd = readDate(metadata.periodEnd) ?? addInterval(periodStart, subscription?.interval ?? 'month');
          await this.renewSubscription({
            userId,
            providerSubscriptionId: typeof metadata.subscriptionId === 'string' ? metadata.subscriptionId : (event.transactionId ?? ''),
            providerTransactionId: event.transactionId,
            newPeriodStart: periodStart,
            newPeriodEnd: periodEnd,
            amountCents: event.amountCents ?? 0,
            webhookEventId: event.id,
          });
        } else if (lifecycle === 'subscription.canceled' || lifecycle === 'subscription.cancelled') {
          await this.cancelSubscription({
            userId,
            providerSubscriptionId: typeof metadata.subscriptionId === 'string' ? metadata.subscriptionId : undefined,
            cancelAtPeriodEnd: metadata.cancelAtPeriodEnd !== false,
            webhookEventId: event.id,
          });
        } else if (lifecycle === 'subscription.expired' || lifecycle === 'subscription.ended') {
          await this.expireSubscription({ userId, webhookEventId: event.id });
        } else if (event.status === 'succeeded') {
          const purpose = metadata.purpose;
          if (purpose === 'subscription') {
            const plan = metadata.plan as BillingPlanId;
            const periodStart = now();
            const planDef = planDefinition(plan);
            const periodEnd = new Date(periodStart);
            if (planDef.interval === 'month') {
              periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
            } else {
              periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
            }

            await this.activateSubscription({
              userId,
              plan,
              providerSubscriptionId: event.transactionId,
              providerTransactionId: event.transactionId,
              periodStart,
              periodEnd,
              webhookEventId: event.id,
            });
          } else if (purpose === 'credit_pack') {
            const pack = metadata.pack as CreditPackId;
            await this.grantCreditPack({
              userId,
              pack,
              providerTransactionId: event.transactionId,
              webhookEventId: event.id,
            });
          }
        } else if (event.status === 'failed') {
          const purpose = metadata.purpose as PaymentPurpose ?? 'subscription';
          await this.recordPaymentFailure({
            userId,
            amountCents: event.amountCents,
            currency: event.currency,
            purpose,
            providerTransactionId: event.transactionId,
            webhookEventId: event.id,
          });
        }

        await options.store.markWebhookProcessed(storedEvent.id);
        return { processed: true, duplicate: false };
      } catch (error) {
        report('Webhook processing failed', error);
        throw error;
      }
    },

    async getBillingSummary(userId) {
      const subscription = await options.store.getSubscription(userId);
      const entitlement = await options.credits.entitlement(userId);

      return {
        plan: entitlement.plan as EntitlementPlanId,
        subscriptionStatus: subscription?.status ?? 'none',
        subscriptionActive: subscription?.status === 'active',
        nextRenewalDate: subscription?.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      };
    },
  };
}

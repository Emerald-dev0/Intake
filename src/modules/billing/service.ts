/** Amounts are integer cents. Every mutation is idempotent: the same event twice has the effect of once. */

import type { CreditService } from '../credits/service.ts';
import type { EntitlementPlanId } from '../plans/plans.ts';
import { PLANS, entitlementPlanFor, isBillingPlanId, isCreditPackId, type BillingCurrency, type BillingPlanId, type CreditPackId } from '../plans/plans.ts';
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
  | 'subscription_past_due'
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
  }): Promise<boolean>;

  renewSubscription(input: {
    userId: string;
    providerSubscriptionId: string;
    providerTransactionId: string | null;
    newPeriodStart: Date;
    newPeriodEnd: Date;
    amountCents: number;
    webhookEventId?: string;
  }): Promise<boolean>;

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
    purchaseId?: string | null;
    webhookEventId?: string;
  }): Promise<boolean>;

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
  // Concurrent deliveries of one event run one at a time in this process; the
  // second then sees the stored event as processed. Effect-level guards below
  // (transaction id, purchase claim) cover redelivery under a new event id.
  const webhookQueues = new Map<string, Promise<unknown>>();

  function serializedWebhook<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = webhookQueues.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    webhookQueues.set(key, next.then(() => undefined, () => undefined));
    return next;
  }

  async function paymentAlreadySucceeded(providerTransactionId: string | null): Promise<boolean> {
    if (!providerTransactionId) return false;
    const existing = await options.store.getPaymentByProviderTransactionId(providerTransactionId);
    return existing?.status === 'succeeded';
  }

  async function emitEvent(event: BillingEvent): Promise<void> {
    if (options.onBillingEvent) {
      try {
        await options.onBillingEvent(event);
      } catch (error) {
        report('Billing event handler failed', error);
      }
    }
  }

  async function markPastDue(userId: string): Promise<boolean> {
    const subscription = await options.store.getSubscription(userId);
    if (!subscription) return false;
    await options.store.updateSubscription(subscription.id, { status: 'past_due' });
    // Stored plan stays Pro with a past_due status; entitlement reads treat
    // that as Free, so the reserve stops counting until a payment succeeds.
    await options.credits.setPlan(userId, {
      plan: entitlementPlanFor(subscription.plan),
      subscriptionStatus: 'past_due',
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd,
    });
    await emitEvent({ type: 'subscription_past_due', userId, data: { plan: subscription.plan } });
    return true;
  }

  async function handleRefund(event: WebhookEvent, userId: string): Promise<boolean> {
    const payment = event.transactionId
      ? await options.store.getPaymentByProviderTransactionId(event.transactionId)
      : null;
    const purpose = typeof event.metadata.purpose === 'string' ? event.metadata.purpose : payment?.purpose;

    if (payment && payment.status !== 'refunded') {
      await options.store.updatePayment(payment.id, { status: 'refunded' });
    }

    if (purpose === 'credit_pack') {
      const purchaseId = typeof event.metadata.purchaseId === 'string'
        ? event.metadata.purchaseId
        : payment?.creditPurchaseId ?? null;
      let purchase = purchaseId ? await options.store.getCreditPurchase(purchaseId) : null;
      if (!purchase && isCreditPackId(event.metadata.pack)) {
        const purchases = await options.store.listCreditPurchases(userId, { limit: 50, offset: 0 });
        purchase = purchases.items.find(p => p.pack === event.metadata.pack && p.status === 'granted') ?? null;
      }
      if (!purchase || purchase.userId !== userId) {
        report('Refund for unknown credit purchase', { eventId: event.id, userId });
        return false;
      }
      await options.store.refundCreditPurchase(purchase.id);
      // Idempotent by purchase id, so a redelivered refund revokes once.
      await options.credits.revokePurchasedCredits({
        userId, purchaseId: purchase.id, credits: purchase.credits, now: now(),
      });
      return true;
    }

    // A refunded subscription payment revokes Pro now, not at period end.
    const subscription = await options.store.getSubscription(userId);
    if (subscription) {
      await options.store.updateSubscription(subscription.id, {
        status: 'canceled', cancelAtPeriodEnd: false, canceledAt: now(),
      });
    }
    await options.credits.setPlan(userId, {
      plan: 'free', subscriptionStatus: 'canceled', periodStart: null, periodEnd: null,
    });
    await emitEvent({
      type: 'subscription_ended', userId,
      data: { plan: subscription?.plan ?? null, refunded: true },
    });
    return true;
  }

  function amountMatches(event: WebhookEvent, amountCents: number, currency: string): boolean {
    return event.amountCents === amountCents && event.currency === currency;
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

      // The purchase exists before checkout so the provider metadata names the
      // exact purchase a later webhook must grant, not the newest pending one.
      const purchase = await options.store.createCreditPurchase({
        userId: input.userId,
        pack: input.pack,
        credits: pack.credits,
        amountCents: pack.priceCents,
        currency: pack.currency,
      });

      let session;
      try {
        session = await options.paymentProvider.createCheckout({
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
            purchaseId: purchase.id,
          },
        });
      } catch (error) {
        await options.store.failCreditPurchase(purchase.id).catch(() => undefined);
        throw error;
      }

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

      // One paid transaction activates once, however often it is redelivered.
      if (await paymentAlreadySucceeded(input.providerTransactionId)) return false;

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
      return true;
    },

    async renewSubscription(input) {
      const subscription = await options.store.getSubscription(input.userId);
      if (!subscription) {
        report('Renewal for unknown subscription', { userId: input.userId, providerSubscriptionId: input.providerSubscriptionId });
        return false;
      }

      // One paid transaction renews once, however often it is redelivered.
      if (await paymentAlreadySucceeded(input.providerTransactionId)) return false;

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
      return true;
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

      // Grant the paid purchase when it is named; only fall back to the newest
      // pending purchase for checkouts created before metadata carried the id.
      let purchase = null;
      if (input.purchaseId) {
        const named = await options.store.getCreditPurchase(input.purchaseId);
        if (!named || named.userId !== input.userId || named.pack !== input.pack) {
          report('Credit pack grant: named purchase does not match', { userId: input.userId, pack: input.pack });
          return false;
        }
        purchase = named;
      } else {
        const purchases = await options.store.listCreditPurchases(input.userId, { limit: 50, offset: 0 });
        purchase = purchases.items.find(p => p.pack === input.pack && p.status === 'pending')
          ?? purchases.items.find(p => p.pack === input.pack && p.status === 'granted')
          ?? null;
      }

      if (!purchase) {
        report('Credit pack grant: no pending purchase found', { userId: input.userId, pack: input.pack });
        return false;
      }
      if (purchase.status === 'refunded' || purchase.status === 'failed') return false;

      if (input.providerTransactionId) {
        await this.recordPaymentSuccess({
          userId: input.userId,
          amountCents: purchase.amountCents,
          currency: purchase.currency,
          purpose: 'credit_pack',
          providerTransactionId: input.providerTransactionId,
          creditPurchaseId: purchase.id,
        });
      }

      if (purchase.status === 'granted') {
        // Redelivery, or a purchase granted before the ledger grant existed:
        // the ledger insert is idempotent by purchase id, so this only repairs.
        await options.credits.grantPurchasedCredits({
          userId: input.userId, purchaseId: purchase.id, credits: purchase.credits, now: now(),
        });
        return false;
      }

      // Postgres marks the purchase granted and inserts the credit_purchase
      // ledger row in one transaction. The memory store cannot reach the
      // ledger, so grant through the credit service there; either way the
      // ledger row is keyed by purchase id and inserted at most once.
      const claimed = await options.store.claimCreditPurchaseGrant(purchase.id);
      if (!claimed) return false;
      if (!claimed.ledgerGranted) {
        await options.credits.grantPurchasedCredits({
          userId: input.userId, purchaseId: purchase.id, credits: purchase.credits, now: now(),
        });
      }

      await emitEvent({
        type: 'credit_pack_purchased',
        userId: input.userId,
        data: {
          pack: input.pack,
          credits: purchase.credits,
          amountCents: purchase.amountCents,
          purchaseId: purchase.id,
        },
      });
      return true;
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
      if (input.providerTransactionId) {
        const existing = await options.store.getPaymentByProviderTransactionId(input.providerTransactionId);
        if (existing) return;
      }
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
      // No event id means no idempotency key; never process it.
      if (!event.id) {
        report('Webhook event missing id', { type: event.type });
        return { processed: false, duplicate: false };
      }
      return serializedWebhook(`${options.paymentProvider.id}:${event.id}`, async () => {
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
        const userId = typeof metadata.userId === 'string' && metadata.userId ? metadata.userId : null;
        if (!userId) {
          report('Webhook event missing userId in metadata', { eventId: event.id, type: event.type });
          await options.store.markWebhookProcessed(storedEvent.id);
          return { processed: false, duplicate: false };
        }

        try {
          // Security: only signed webhook events drive the lifecycle. A customer returning from checkout proves nothing.
          // Amounts are checked against the server price; a signed event for the
          // wrong amount grants nothing.
          const lifecycle = event.type.toLowerCase();
          let processed = false;

          if (event.status === 'refunded' || lifecycle.includes('refund')) {
            processed = await handleRefund(event, userId);
          } else if (lifecycle === 'subscription.past_due' || lifecycle === 'invoice.payment_failed') {
            processed = await markPastDue(userId);
          } else if (lifecycle === 'subscription.renewed' || lifecycle === 'subscription.charged' || lifecycle === 'invoice.paid') {
            const subscription = await options.store.getSubscription(userId);
            if (!subscription) {
              report('Renewal for unknown subscription', { eventId: event.id, userId });
            } else if (!event.transactionId) {
              report('Renewal without a transaction id', { eventId: event.id, userId });
            } else if (!amountMatches(event, planDefinition(subscription.plan).priceCents, planDefinition(subscription.plan).currency)) {
              report('Renewal amount does not match the server price', { eventId: event.id, userId });
            } else {
              const periodStart = readDate(metadata.periodStart) ?? subscription.currentPeriodEnd ?? now();
              const periodEnd = readDate(metadata.periodEnd) ?? addInterval(periodStart, subscription.interval ?? 'month');
              processed = await this.renewSubscription({
                userId,
                providerSubscriptionId: typeof metadata.subscriptionId === 'string' ? metadata.subscriptionId : event.transactionId,
                providerTransactionId: event.transactionId,
                newPeriodStart: periodStart,
                newPeriodEnd: periodEnd,
                amountCents: event.amountCents ?? 0,
                webhookEventId: event.id,
              });
            }
          } else if (lifecycle === 'subscription.canceled' || lifecycle === 'subscription.cancelled') {
            await this.cancelSubscription({
              userId,
              providerSubscriptionId: typeof metadata.subscriptionId === 'string' ? metadata.subscriptionId : undefined,
              cancelAtPeriodEnd: metadata.cancelAtPeriodEnd !== false,
              webhookEventId: event.id,
            });
            processed = true;
          } else if (lifecycle === 'subscription.expired' || lifecycle === 'subscription.ended') {
            await this.expireSubscription({ userId, webhookEventId: event.id });
            processed = true;
          } else if (event.status === 'succeeded') {
            if (!event.transactionId) {
              report('Payment without a transaction id', { eventId: event.id, userId });
            } else if (metadata.purpose === 'subscription') {
              const plan = metadata.plan;
              if (!isBillingPlanId(plan) || plan === 'free') {
                report('Payment for an unknown plan', { eventId: event.id, userId });
              } else if (!amountMatches(event, planDefinition(plan).priceCents, planDefinition(plan).currency)) {
                report('Payment amount does not match the server price', { eventId: event.id, userId });
              } else {
                const periodStart = now();
                const periodEnd = addInterval(periodStart, planDefinition(plan).interval);
                processed = await this.activateSubscription({
                  userId,
                  plan,
                  providerSubscriptionId: event.transactionId,
                  providerTransactionId: event.transactionId,
                  periodStart,
                  periodEnd,
                  webhookEventId: event.id,
                });
              }
            } else if (metadata.purpose === 'credit_pack') {
              const pack = metadata.pack;
              const purchaseId = typeof metadata.purchaseId === 'string' ? metadata.purchaseId : null;
              const purchase = purchaseId ? await options.store.getCreditPurchase(purchaseId) : null;
              if (!isCreditPackId(pack)) {
                report('Payment for an unknown credit pack', { eventId: event.id, userId });
              } else if (purchaseId && (!purchase || purchase.userId !== userId)) {
                report('Payment for an unknown credit purchase', { eventId: event.id, userId });
              } else if (!amountMatches(event, purchase?.amountCents ?? creditPackDefinition(pack).priceCents, purchase?.currency ?? creditPackDefinition(pack).currency)) {
                report('Credit pack amount does not match the server price', { eventId: event.id, userId });
              } else {
                processed = await this.grantCreditPack({
                  userId,
                  pack,
                  providerTransactionId: event.transactionId,
                  purchaseId,
                  webhookEventId: event.id,
                });
              }
            } else {
              report('Payment with an unknown purpose', { eventId: event.id, userId });
            }
          } else if (event.status === 'failed') {
            const purpose: PaymentPurpose = metadata.purpose === 'credit_pack' || metadata.purpose === 'subscription_renewal'
              ? metadata.purpose
              : 'subscription';
            await this.recordPaymentFailure({
              userId,
              amountCents: event.amountCents,
              currency: event.currency,
              purpose,
              providerTransactionId: event.transactionId,
              webhookEventId: event.id,
            });
            if (purpose === 'subscription_renewal') await markPastDue(userId);
            processed = true;
          }

          await options.store.markWebhookProcessed(storedEvent.id);
          return { processed, duplicate: false };
        } catch (error) {
          report('Webhook processing failed', error);
          throw error;
        }
      });
    },

    async getBillingSummary(userId) {
      const subscription = await options.store.getSubscription(userId);
      const entitlement = await options.credits.entitlement(userId);

      return {
        plan: entitlement.plan as EntitlementPlanId,
        subscriptionStatus: subscription?.status ?? 'none',
        subscriptionActive: (subscription?.status === 'active' || subscription?.status === 'trialing')
          && (!subscription.currentPeriodEnd || subscription.currentPeriodEnd.getTime() > now().getTime()),
        nextRenewalDate: subscription?.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      };
    },
  };
}

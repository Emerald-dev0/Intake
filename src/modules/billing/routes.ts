/** Security: the frontend never submits prices, amounts or user ids that affect billing. */

import { Router } from 'express';
import type { BillingService } from './service.ts';
import type { PaymentProvider } from './payment-provider.ts';
import type { BillingStore } from './store.ts';
import { isBillingPlanId, isCreditPackId, PAID_BILLING_ENABLED, formatMoney } from '../plans/plans.ts';
import { billingSettings, effectiveCreditPackDefinition, effectiveCreditPacks, effectivePlanDefinition, effectivePlans } from '../plans/settings.ts';

interface SessionUser { id: string; email: string; name: string }

interface GetSession {
  (req: import('express').Request): Promise<SessionUser | null>;
}

const sessionUsers = new WeakMap<import('express').Request, SessionUser>();
const rawBodies = new WeakMap<import('express').Request, string>();

function sessionUser(req: import('express').Request): SessionUser {
  const user = sessionUsers.get(req);
  if (!user) throw new Error('billing route ran without requireAuth');
  return user;
}

export interface BillingRouterOptions {
  billing: BillingService;
  store: BillingStore;
  paymentProvider: PaymentProvider;
  getSession: GetSession;
  webhookSecret?: string;
}

export function createBillingRouter(options: BillingRouterOptions): Router {
  const router = Router();

  async function requireAuth(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) {
    const session = await options.getSession(req);
    if (!session) return res.status(401).json({ error: 'not_authenticated' });
    sessionUsers.set(req, session);
    next();
  }

  router.get('/plans', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      paidBillingEnabled: PAID_BILLING_ENABLED,
      plans: effectivePlans().map(p => ({
        id: p.id,
        label: p.label,
        interval: p.interval,
        priceCents: p.priceCents,
        priceFormatted: formatMoney(p.priceCents),
        currency: p.currency,
        dailyCredits: p.dailyCredits,
        subscriptionCreditsPerPeriod: p.subscriptionCreditsPerPeriod,
        active: p.priceCents === 0 ? p.active : (p.active && PAID_BILLING_ENABLED),
      })),
      creditPacks: effectiveCreditPacks().map(p => ({
        id: p.id,
        label: p.label,
        credits: p.credits,
        priceCents: p.priceCents,
        priceFormatted: formatMoney(p.priceCents),
        currency: p.currency,
        active: p.active && PAID_BILLING_ENABLED,
      })),
    });
  });

  router.post('/checkout/subscription', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const { plan } = req.body as { plan?: unknown };

      if (!PAID_BILLING_ENABLED) {
        return res.status(503).json({ error: 'billing_unavailable', message: `Paid plans are coming soon. Everyone is on Free with ${billingSettings.get().freeDailyCredits} daily credits.` });
      }

      if (!isBillingPlanId(plan)) {
        return res.status(400).json({ error: 'invalid_plan', message: 'A valid plan is required.' });
      }

      const planDef = effectivePlanDefinition(plan);
      if (planDef.priceCents === 0) {
        return res.status(400).json({ error: 'free_plan', message: 'The free plan does not require checkout.' });
      }
      if (!planDef.active) {
        return res.status(400).json({ error: 'plan_unavailable', message: 'This plan is not currently available.' });
      }

      const appOrigin = process.env.BETTER_AUTH_URL || 'http://localhost:5173';
      const result = await options.billing.createSubscriptionCheckout({
        userId: user.id,
        plan,
        successUrl: `${appOrigin}/app/billing?checkout=success`,
        cancelUrl: `${appOrigin}/app/billing?checkout=canceled`,
        customerEmail: user.email,
      });

      res.json({
        checkoutUrl: result.checkoutUrl,
        sessionId: result.sessionId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Checkout failed';
      res.status(500).json({ error: 'checkout_failed', message });
    }
  });

  router.post('/checkout/credit-pack', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const { pack } = req.body as { pack?: unknown };

      if (!PAID_BILLING_ENABLED) {
        return res.status(503).json({ error: 'billing_unavailable', message: `Credit packs are coming soon. Everyone is on Free with ${billingSettings.get().freeDailyCredits} daily credits.` });
      }

      if (!isCreditPackId(pack)) {
        return res.status(400).json({ error: 'invalid_pack', message: 'A valid credit pack is required.' });
      }

      const packDef = effectiveCreditPackDefinition(pack);
      if (!packDef.active) {
        return res.status(400).json({ error: 'pack_unavailable', message: 'This credit pack is not currently available.' });
      }

      const appOrigin = process.env.BETTER_AUTH_URL || 'http://localhost:5173';
      const result = await options.billing.createCreditPackCheckout({
        userId: user.id,
        pack,
        successUrl: `${appOrigin}/app/billing?checkout=success&pack=${pack}`,
        cancelUrl: `${appOrigin}/app/billing?checkout=canceled`,
        customerEmail: user.email,
      });

      res.json({
        checkoutUrl: result.checkoutUrl,
        sessionId: result.sessionId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Checkout failed';
      res.status(500).json({ error: 'checkout_failed', message });
    }
  });

  router.get('/summary', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const summary = await options.billing.getBillingSummary(user.id);
      res.set('Cache-Control', 'no-store');
      res.json(summary);
    } catch (error) {
      res.status(500).json({ error: 'billing_unavailable' });
    }
  });

  router.get('/history', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const offset = Math.max(0, Number(req.query.offset) || 0);

      const [payments, purchases] = await Promise.all([
        options.store.listPayments(user.id, { limit, offset }),
        options.store.listCreditPurchases(user.id, { limit, offset }),
      ]);

      res.set('Cache-Control', 'no-store');
      res.json({
        payments: payments.items.map(p => ({
          id: p.id,
          amountCents: p.amountCents,
          amountFormatted: formatMoney(p.amountCents),
          currency: p.currency,
          purpose: p.purpose,
          status: p.status,
          createdAt: p.createdAt.toISOString(),
        })),
        creditPurchases: purchases.items.map(p => ({
          id: p.id,
          pack: p.pack,
          credits: p.credits,
          amountCents: p.amountCents,
          amountFormatted: formatMoney(p.amountCents),
          currency: p.currency,
          status: p.status,
          grantedAt: p.grantedAt?.toISOString() ?? null,
          createdAt: p.createdAt.toISOString(),
        })),
        totalPayments: payments.total,
        totalPurchases: purchases.total,
      });
    } catch (error) {
      res.status(500).json({ error: 'history_unavailable' });
    }
  });

  router.post('/cancel', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const { immediate } = req.body as { immediate?: boolean };

      await options.billing.cancelSubscription({
        userId: user.id,
        cancelAtPeriodEnd: !immediate,
      });

      res.json({ success: true, message: immediate ? 'Subscription canceled immediately.' : 'Subscription will end at the current period.' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Cancellation failed';
      res.status(500).json({ error: 'cancel_failed', message });
    }
  });

  router.get('/invoices', requireAuth, async (req, res) => {
    try {
      const user = sessionUser(req);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const offset = Math.max(0, Number(req.query.offset) || 0);

      const payments = await options.store.listPayments(user.id, { limit, offset });

      const invoices = payments.items
        .filter(p => p.status === 'succeeded')
        .map(p => ({
          id: p.id,
          referenceId: p.providerTransactionId ?? p.id,
          date: p.createdAt.toISOString(),
          description: invoiceDescription(p.purpose, p.metadata),
          amountCents: p.amountCents,
          amountFormatted: formatMoney(p.amountCents),
          currency: p.currency,
          status: p.status,
          provider: p.provider,
        }));

      res.set('Cache-Control', 'no-store');
      res.json({ invoices, total: invoices.length });
    } catch (error) {
      res.status(500).json({ error: 'invoices_unavailable' });
    }
  });

  return router;
}

export const WEBHOOK_BODY_LIMIT_BYTES = 64 * 1024;

export function createBachsWebhookRouter(options: {
  billing: BillingService;
  paymentProvider: PaymentProvider;
}): Router {
  const router = Router();

  // Needs the raw body for signature verification: mount with no JSON middleware before it.
  router.post('/', (_req, res, next) => {
    // Fail closed: without the real adapter and its secret there is no webhook,
    // whatever the provider fallback would have accepted.
    if (options.paymentProvider.webhookConfigured !== true) {
      return res.status(503).json({ error: 'webhook_not_configured' });
    }
    next();
  }, express_rawJson(), async (req, res) => {
    const rawBody = rawBodies.get(req) ?? '';
    const signature = req.headers['x-bachs-signature'] as string | undefined;

    if (!options.paymentProvider.verifyWebhookSignature(rawBody, signature ?? '')) {
      return res.status(401).json({ error: 'invalid_signature' });
    }

    const event = options.paymentProvider.parseWebhookEvent(rawBody);
    if (!event) {
      return res.status(400).json({ error: 'invalid_event' });
    }

    try {
      const result = await options.billing.processWebhookEvent(event);
      if (result.duplicate) {
        return res.json({ received: true, duplicate: true });
      }
      res.json({ received: true, processed: result.processed });
    } catch (error) {
      // 500 so Bachs retries the webhook.
      return res.status(500).json({ error: 'processing_failed' });
    }
  });

  return router;
}

function invoiceDescription(purpose: string, metadata: Record<string, unknown>): string {
  switch (purpose) {
    case 'subscription': return 'Intake Pro subscription';
    case 'subscription_renewal': return 'Intake Pro subscription renewal';
    case 'credit_pack': return `Intake credit pack${metadata.pack ? ` (${metadata.pack})` : ''}`;
    default: return 'Intake billing';
  }
}

/** Bachs signs the raw bytes, so the body must not be altered. */
function express_rawJson() {
  return (req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // Cap while streaming, before signature verification, so an unauthenticated
      // caller cannot make the server buffer an unbounded body. Past the cap the
      // bytes are drained and discarded, never stored.
      if (size > WEBHOOK_BODY_LIMIT_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        return res.status(413).json({ error: 'body_too_large' });
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      rawBodies.set(req, raw);
      try {
        req.body = JSON.parse(raw);
      } catch {
        req.body = {};
      }
      next();
    });
    req.on('error', next);
  };
}

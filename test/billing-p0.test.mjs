import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { createBachsWebhookRouter } from '../src/modules/billing/routes.ts';
import { createBillingService } from '../src/modules/billing/service.ts';
import { createMemoryBillingStore } from '../src/modules/billing/store.ts';
import { createBachsAdapter, createMemoryPaymentProvider, readBachsConfig } from '../src/modules/billing/payment-provider.ts';
import { createBillingRuntime } from '../src/modules/billing/runtime.ts';
import { createCreditService } from '../src/modules/credits/service.ts';
import { createMemoryCreditStore } from '../src/modules/credits/ledger.ts';
import { isProActive } from '../src/modules/credits/entitlements.ts';

// P0 billing: webhook fail-closed, credit-pack ledger grant, subscription expiry/refunds,
// and webhook exactly-once. Fakes only, no real provider.

const NOW = new Date('2026-10-29T00:00:00.000Z');

function fakeProvider(captured = {}) {
  return {
    id: 'bachs',
    webhookConfigured: true,
    async createCheckout(input) {
      captured.checkoutInput = input;
      return {
        id: 'checkout_1', providerSessionId: 'sess_1', checkoutUrl: 'https://checkout.test/sess_1',
        status: 'pending', amountCents: input.amountCents, currency: input.currency,
        metadata: input.metadata, createdAt: NOW,
      };
    },
    async getCheckoutSession() { return null; },
    verifyWebhookSignature: (_raw, signature) => signature === 'good',
    parseWebhookEvent(rawBody) {
      try {
        const payload = JSON.parse(rawBody);
        const data = payload.data ?? payload;
        const status = { succeeded: 'succeeded', paid: 'succeeded', failed: 'failed', refunded: 'refunded', canceled: 'canceled' }[data.status] ?? 'unknown';
        return {
          id: typeof payload.id === 'string' ? payload.id : '',
          type: typeof payload.type === 'string' ? payload.type : '',
          transactionId: typeof data.transaction_id === 'string' ? data.transaction_id : null,
          amountCents: typeof data.amount === 'number' ? data.amount : null,
          currency: typeof data.currency === 'string' ? data.currency.toUpperCase() : null,
          status,
          metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
          rawPayload: payload,
          receivedAt: new Date(),
        };
      } catch { return null; }
    },
  };
}

function boot(captured) {
  const store = createMemoryBillingStore();
  const creditStore = createMemoryCreditStore();
  const credits = createCreditService({ store: creditStore, now: () => NOW });
  const paymentProvider = fakeProvider(captured);
  const billing = createBillingService({ store, credits, paymentProvider, now: () => NOW });
  return { store, creditStore, credits, paymentProvider, billing };
}

const event = (id, type, data) => ({
  id, type, transactionId: data.transactionId ?? null,
  amountCents: data.amountCents ?? null, currency: data.currency ?? null,
  status: data.status ?? 'unknown', metadata: data.metadata ?? {},
  rawPayload: { id, type }, receivedAt: NOW,
});

const paidSubscription = (id, transactionId, extra = {}) => event(id, 'payment.succeeded', {
  transactionId, amountCents: 799, currency: 'USD', status: 'succeeded',
  metadata: { userId: 'user-1', purpose: 'subscription', plan: 'pro_monthly' }, ...extra,
});

// --- a. Webhook fail-closed and body cap ---

test('an unconfigured memory provider never verifies a webhook and the router refuses it', async () => {
  const { billing } = boot();
  const memory = createMemoryPaymentProvider();
  assert.equal(memory.verifyWebhookSignature('{}', ''), false);
  assert.equal(memory.webhookConfigured, false);

  const runtime = createBillingRuntime({ pool: null, credits: boot().credits, env: {} });
  assert.equal(runtime.provider.webhookConfigured, false);
  assert.equal(runtime.provider.verifyWebhookSignature('{}', 'anything'), false);

  const app = express();
  app.use('/api/webhooks/bachs', createBachsWebhookRouter({ billing, paymentProvider: memory }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/bachs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'evt_forged', type: 'payment.succeeded', data: { status: 'succeeded', metadata: { userId: 'user-1', purpose: 'subscription', plan: 'pro_monthly' } } }),
    });
    assert.equal(response.status, 503);
    assert.equal((await billing.getBillingSummary('user-1')).plan, 'free');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('a Bachs adapter without a webhook secret is not webhook-configured', () => {
  const noSecret = createBachsAdapter(readBachsConfig({ BACHS_API_KEY: 'key', BETTER_AUTH_URL: 'https://intake.test' }));
  assert.equal(noSecret.webhookConfigured, false);
  assert.equal(noSecret.verifyWebhookSignature('{}', 'sha256=x'), false);
  const withSecret = createBachsAdapter(readBachsConfig({ BACHS_API_KEY: 'key', BACHS_WEBHOOK_SECRET: 'whsec_x', BETTER_AUTH_URL: 'https://intake.test' }));
  assert.equal(withSecret.webhookConfigured, true);
});

test('a webhook body over 64KB is refused before processing', async () => {
  const { billing, paymentProvider } = boot();
  const app = express();
  app.use('/api/webhooks/bachs', createBachsWebhookRouter({ billing, paymentProvider }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const big = JSON.stringify({ id: 'evt_big', type: 'payment.succeeded', pad: 'x'.repeat(70 * 1024) });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/bachs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bachs-signature': 'good' }, body: big,
    });
    assert.equal(response.status, 413);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

// --- i. Exactly-once basics and amount verification ---

test('the Bachs adapter rejects an event with no id instead of inventing one', () => {
  const adapter = createBachsAdapter(readBachsConfig({ BACHS_API_KEY: 'key', BACHS_WEBHOOK_SECRET: 'whsec_x' }));
  assert.equal(adapter.parseWebhookEvent(JSON.stringify({ type: 'payment.succeeded', data: { status: 'succeeded' } })), null);
  assert.equal(adapter.parseWebhookEvent(JSON.stringify({ id: '', type: 'payment.succeeded' })), null);
  const ok = adapter.parseWebhookEvent(JSON.stringify({ id: 'evt_1', type: 'payment.succeeded', data: { id: 'txn_1', amount: 799, currency: 'usd', status: 'succeeded', metadata: {} } }));
  assert.equal(ok.id, 'evt_1');
  assert.equal(ok.amountCents, 799);
});

test('a signed event with no id is refused by the router', async () => {
  const { billing } = boot();
  const secret = 'whsec_test';
  const adapter = createBachsAdapter({ apiKey: 'key', baseUrl: 'https://api.bachs.io', webhookSecret: secret, appOrigin: 'https://intake.test', configured: true });
  const app = express();
  app.use('/api/webhooks/bachs', createBachsWebhookRouter({ billing, paymentProvider: adapter }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const raw = JSON.stringify({ type: 'payment.succeeded', data: { id: 'txn_1', amount: 799, currency: 'USD', status: 'succeeded', metadata: { userId: 'user-1', purpose: 'subscription', plan: 'pro_monthly' } } });
    const signature = createHmac('sha256', secret).update(raw).digest('hex');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/bachs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bachs-signature': signature }, body: raw,
    });
    assert.equal(response.status, 400);
    assert.equal((await billing.getBillingSummary('user-1')).plan, 'free');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('a payment for the wrong amount or currency does not activate Pro', async () => {
  const { billing, store } = boot();
  const cheap = await billing.processWebhookEvent(paidSubscription('evt_cheap', 'txn_cheap', { amountCents: 1 }));
  assert.equal(cheap.processed, false);
  assert.equal(await store.getSubscription('user-1'), null);
  const wrongCurrency = await billing.processWebhookEvent(paidSubscription('evt_eur', 'txn_eur', { currency: 'EUR' }));
  assert.equal(wrongCurrency.processed, false);
  assert.equal((await billing.getBillingSummary('user-1')).plan, 'free');
  const noAmount = await billing.processWebhookEvent(paidSubscription('evt_noamt', 'txn_noamt', { amountCents: null }));
  assert.equal(noAmount.processed, false);
  assert.equal((await billing.getBillingSummary('user-1')).plan, 'free');
});

test('redelivery with a new event id but the same transaction does not extend Pro again', async () => {
  const { billing, store } = boot();
  await billing.processWebhookEvent(paidSubscription('evt_1', 'txn_1'));
  const firstEnd = (await store.getSubscription('user-1')).currentPeriodEnd;
  assert.equal(firstEnd.toISOString(), '2026-11-29T00:00:00.000Z');

  // Same payment redelivered under a fresh event id.
  const again = await billing.processWebhookEvent(paidSubscription('evt_1_redelivered', 'txn_1'));
  assert.equal(again.processed, false);
  assert.equal((await store.getSubscription('user-1')).currentPeriodEnd.toISOString(), firstEnd.toISOString());

  // A renewal extends once; its redelivery under a new event id does not extend twice.
  const renewal = id => event(id, 'subscription.renewed', {
    transactionId: 'txn_2', amountCents: 799, currency: 'USD', status: 'succeeded',
    metadata: { userId: 'user-1', purpose: 'subscription' },
  });
  await billing.processWebhookEvent(renewal('evt_2'));
  assert.equal((await store.getSubscription('user-1')).currentPeriodEnd.toISOString(), '2026-12-29T00:00:00.000Z');
  const renewalAgain = await billing.processWebhookEvent(renewal('evt_2_redelivered'));
  assert.equal(renewalAgain.processed, false);
  assert.equal((await store.getSubscription('user-1')).currentPeriodEnd.toISOString(), '2026-12-29T00:00:00.000Z');
});

test('concurrent delivery of the same renewal extends Pro once', async () => {
  const { billing, store } = boot();
  await billing.processWebhookEvent(paidSubscription('evt_1', 'txn_1'));
  const renewal = event('evt_2', 'subscription.renewed', {
    transactionId: 'txn_2', amountCents: 799, currency: 'USD', status: 'succeeded',
    metadata: { userId: 'user-1', purpose: 'subscription' },
  });
  const results = await Promise.all([
    billing.processWebhookEvent(renewal),
    billing.processWebhookEvent({ ...renewal }),
    billing.processWebhookEvent({ ...renewal }),
  ]);
  assert.equal(results.filter(r => r.processed).length, 1);
  assert.equal((await store.getSubscription('user-1')).currentPeriodEnd.toISOString(), '2026-12-29T00:00:00.000Z');
});

// --- g. Credit pack ledger grant ---

test('granting a credit pack credits the ledger once, never expires, and counts toward affordability', async () => {
  const { billing, store, creditStore, credits } = boot();
  const purchase = await store.createCreditPurchase({ userId: 'user-1', pack: 'starter', credits: 100, amountCents: 199, currency: 'USD' });

  await billing.grantCreditPack({ userId: 'user-1', pack: 'starter', providerTransactionId: 'txn_pack_1', purchaseId: purchase.id });
  await billing.grantCreditPack({ userId: 'user-1', pack: 'starter', providerTransactionId: 'txn_pack_1', purchaseId: purchase.id });

  const ledger = await creditStore.ledger('user-1');
  const grants = ledger.filter(row => row.entryType === 'credit_purchase');
  assert.equal(grants.length, 1, 'one ledger grant per purchase');
  assert.equal(grants[0].bucket, 'purchased');
  assert.equal(grants[0].credits, 100);
  assert.equal((await store.getCreditPurchase(purchase.id)).status, 'granted');

  // Daily 20 plus purchased 100.
  assert.equal((await credits.balance('user-1')).availableCredits, 120);
  // Spending past the daily allowance draws on purchased credits.
  await credits.charge({ userId: 'user-1', operationType: 'form_create', operationKey: 'op-pack-1', cost: 25 });
  assert.equal((await credits.balance('user-1')).availableCredits, 95);
  // Purchased credits do not expire with the calendar month.
  const later = new Date('2027-02-15T00:00:00.000Z');
  assert.equal((await credits.balance('user-1', later)).availableCredits, 115, 'fresh daily 20 plus the remaining purchased 95');
  // Affordability counts the purchased bucket even with the daily allowance spent.
  await credits.charge({ userId: 'user-1', operationType: 'form_create', operationKey: 'op-pack-2', cost: 20, now: later });
  await credits.assertCanAfford('user-1', 50, later);
});

test('a credit pack grant targets the paid purchase, not the newest pending one', async () => {
  const { billing, store, credits } = boot();
  const older = await store.createCreditPurchase({ userId: 'user-1', pack: 'starter', credits: 100, amountCents: 199, currency: 'USD' });
  const newer = await store.createCreditPurchase({ userId: 'user-1', pack: 'starter', credits: 100, amountCents: 199, currency: 'USD' });
  await billing.grantCreditPack({ userId: 'user-1', pack: 'starter', providerTransactionId: 'txn_old', purchaseId: older.id });
  assert.equal((await store.getCreditPurchase(older.id)).status, 'granted');
  assert.equal((await store.getCreditPurchase(newer.id)).status, 'pending');
  assert.equal((await credits.balance('user-1')).availableCredits, 120);
});

test('credit pack checkout names the purchase in provider metadata', async () => {
  const captured = {};
  const { billing, store } = boot(captured);
  await billing.createCreditPackCheckout({
    userId: 'user-1', pack: 'starter',
    successUrl: 'https://intake.test/ok', cancelUrl: 'https://intake.test/no', customerEmail: 'a@example.com',
  });
  const purchases = await store.listCreditPurchases('user-1', { limit: 10, offset: 0 });
  assert.equal(purchases.items.length, 1);
  assert.equal(captured.checkoutInput.metadata.purchaseId, purchases.items[0].id);
});

// --- h. Subscription expiry, past_due, refunds ---

test('entitlement respects period end and status at read time', async () => {
  const { credits } = boot();
  await credits.setPlan('user-1', {
    plan: 'pro', subscriptionStatus: 'active',
    periodStart: new Date('2026-09-29T00:00:00.000Z'), periodEnd: new Date('2026-10-29T00:00:00.000Z'),
  });
  const expired = await credits.balance('user-1', NOW);
  assert.deepEqual({ plan: expired.plan, monthly: expired.monthlyRemaining }, { plan: 'free', monthly: 0 });
  assert.equal(isProActive(await credits.entitlement('user-1'), NOW), false);

  await credits.setPlan('user-2', {
    plan: 'pro', subscriptionStatus: 'past_due',
    periodStart: NOW, periodEnd: new Date('2026-11-29T00:00:00.000Z'),
  });
  const pastDue = await credits.balance('user-2', NOW);
  assert.deepEqual({ plan: pastDue.plan, monthly: pastDue.monthlyRemaining, status: pastDue.subscriptionStatus },
    { plan: 'free', monthly: 0, status: 'past_due' });

  await credits.setPlan('user-3', {
    plan: 'pro', subscriptionStatus: 'canceled',
    periodStart: NOW, periodEnd: new Date('2026-11-29T00:00:00.000Z'),
  });
  assert.equal((await credits.balance('user-3', NOW)).plan, 'free');

  await credits.setPlan('user-4', {
    plan: 'pro', subscriptionStatus: 'active',
    periodStart: NOW, periodEnd: new Date('2026-11-29T00:00:00.000Z'),
  });
  const active = await credits.balance('user-4', NOW);
  assert.deepEqual({ plan: active.plan, monthly: active.monthlyRemaining }, { plan: 'pro', monthly: 1000 });
  assert.equal(isProActive(await credits.entitlement('user-4'), NOW), true);
});

test('a past_due webhook takes away the Pro reserve', async () => {
  const { billing, credits } = boot();
  await billing.processWebhookEvent(paidSubscription('evt_1', 'txn_1'));
  assert.equal((await credits.balance('user-1')).monthlyRemaining, 1000);
  await billing.processWebhookEvent(event('evt_past_due', 'subscription.past_due', {
    status: 'unknown', metadata: { userId: 'user-1' },
  }));
  const balance = await credits.balance('user-1');
  assert.deepEqual({ plan: balance.plan, monthly: balance.monthlyRemaining }, { plan: 'free', monthly: 0 });
  assert.equal((await billing.getBillingSummary('user-1')).subscriptionActive, false);
});

test('a subscription refund revokes Pro and marks the payment refunded', async () => {
  const { billing, store, credits } = boot();
  await billing.processWebhookEvent(paidSubscription('evt_1', 'txn_1'));
  assert.equal((await billing.getBillingSummary('user-1')).plan, 'pro');
  await billing.processWebhookEvent(event('evt_refund', 'payment.refunded', {
    transactionId: 'txn_1', amountCents: 799, currency: 'USD', status: 'refunded',
    metadata: { userId: 'user-1', purpose: 'subscription', plan: 'pro_monthly' },
  }));
  assert.equal((await billing.getBillingSummary('user-1')).plan, 'free');
  assert.equal((await billing.getBillingSummary('user-1')).subscriptionActive, false);
  assert.equal((await credits.balance('user-1')).monthlyRemaining, 0);
  const payment = await store.getPaymentByProviderTransactionId('txn_1');
  assert.equal(payment.status, 'refunded');
});

test('a credit pack refund revokes the purchased credits once', async () => {
  const { billing, store, credits } = boot();
  const purchase = await store.createCreditPurchase({ userId: 'user-1', pack: 'starter', credits: 100, amountCents: 199, currency: 'USD' });
  const paid = event('evt_pack', 'payment.succeeded', {
    transactionId: 'txn_pack', amountCents: 199, currency: 'USD', status: 'succeeded',
    metadata: { userId: 'user-1', purpose: 'credit_pack', pack: 'starter', purchaseId: purchase.id },
  });
  await billing.processWebhookEvent(paid);
  assert.equal((await credits.balance('user-1')).availableCredits, 120);

  const refund = id => event(id, 'payment.refunded', {
    transactionId: 'txn_pack', amountCents: 199, currency: 'USD', status: 'refunded',
    metadata: { userId: 'user-1', purpose: 'credit_pack', pack: 'starter', purchaseId: purchase.id },
  });
  await billing.processWebhookEvent(refund('evt_pack_refund'));
  assert.equal((await credits.balance('user-1')).availableCredits, 20);
  assert.equal((await store.getCreditPurchase(purchase.id)).status, 'refunded');
  // Redelivered refund does not drive the balance below the daily allowance.
  await billing.processWebhookEvent(refund('evt_pack_refund_again'));
  assert.equal((await credits.balance('user-1')).availableCredits, 20);
});

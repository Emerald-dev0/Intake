import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createBachsWebhookRouter, createBillingRouter } from '../src/modules/billing/routes.ts';
import { createBillingService } from '../src/modules/billing/service.ts';
import { createMemoryBillingStore } from '../src/modules/billing/store.ts';
import { createCreditService } from '../src/modules/credits/service.ts';
import { createMemoryCreditStore } from '../src/modules/credits/ledger.ts';

// The webhook is the authority for payments; these tests run in order against one account.
const SECRET = 'whsec_test_secret';
const sign = body => `sha256=${Buffer.from(`${SECRET}:${body}`).toString('hex')}`;

let server;
let baseUrl;
let store;
let credits;
let billing;

/** A provider that signs with the shared secret and maps events the way the Bachs adapter does. */
const paymentProvider = {
  configured: true,
  webhookConfigured: true,
  async createCheckoutSession(input) {
    return { id: `cs_${input.metadata.userId}`, url: `https://checkout.test/${input.metadata.userId}`, status: 'pending', provider: 'bachs' };
  },
  async getCheckoutSession(id) {
    return { id, url: 'https://checkout.test/x', status: 'completed', provider: 'bachs' };
  },
  // A plain comparison: the test is about the flow, not constant-time comparison.
  verifyWebhookSignature: (rawBody, signatureHeader) => Boolean(signatureHeader) && signatureHeader === sign(rawBody),
  parseWebhookEvent(rawBody) {
    try {
      const payload = JSON.parse(rawBody);
      const data = payload.data ?? payload;
      const status = { succeeded: 'succeeded', paid: 'succeeded', failed: 'failed', canceled: 'canceled' }[data.status] ?? 'pending';
      return {
        id: typeof payload.id === 'string' ? payload.id : 'evt_unknown',
        type: typeof payload.type === 'string' ? payload.type : '',
        transactionId: typeof data.transaction_id === 'string' ? data.transaction_id : null,
        amountCents: typeof data.amount === 'number' ? data.amount : null,
        currency: typeof data.currency === 'string' ? data.currency.toUpperCase() : null,
        status,
        metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
        rawPayload: payload,
        receivedAt: new Date(),
      };
    } catch {
      return null;
    }
  },
};

async function webhook(body, signature) {
  const raw = JSON.stringify(body);
  const response = await fetch(`${baseUrl}/api/webhooks/bachs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-bachs-signature': signature ?? sign(raw) }, body: raw,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const SUBSCRIPTION = { userId: 'user_owner', subscriptionId: 'sub_bachs_1' };
const paid = (id, type, transactionId, extra = {}) => ({
  id, type,
  data: { transaction_id: transactionId, amount: 799, currency: 'USD', status: 'succeeded', metadata: { ...SUBSCRIPTION, purpose: 'subscription', plan: 'pro_monthly', ...extra } },
});

before(async () => {
  store = createMemoryBillingStore();
  credits = createCreditService({ store: createMemoryCreditStore(), now: () => new Date('2026-10-29T00:00:00.000Z') });
  billing = createBillingService({ store, credits, paymentProvider, onBillingEvent: () => {} });
  const app = express();
  app.use('/api/webhooks/bachs', createBachsWebhookRouter({ billing, paymentProvider }));
  app.use('/api/billing', createBillingRouter({
    billing, store, paymentProvider, getSession: async () => ({ id: 'user_owner', email: 'owner@example.com', name: 'Owner' }),
  }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise(resolve => server.close(resolve)));

test('a webhook with a wrong or missing signature is refused', async () => {
  const wrong = await webhook({ id: 'evt_bad', type: 'payment.succeeded' }, 'sha256=nope');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, 'invalid_signature');
  assert.equal((await webhook({ id: 'evt_none', type: 'payment.succeeded' }, '')).status, 401);
});

test('a payment activates the plan, and the plan is what the account gets', async () => {
  const response = await webhook(paid('evt_paid_1', 'payment.succeeded', 'txn_1'));
  assert.equal(response.status, 200);
  assert.equal(response.body.received, true);
  const summary = await billing.getBillingSummary('user_owner');
  assert.equal(summary.subscriptionActive, true);
  assert.equal(summary.plan, 'pro');
});

test('the same delivery twice is one payment', async () => {
  const replay = await webhook(paid('evt_paid_1', 'payment.succeeded', 'txn_1'));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
});

test('a renewal moves the period forward', async () => {
  const response = await webhook(paid('evt_paid_2', 'subscription.renewed', 'txn_2', { periodStart: '2027-11-29T00:00:00.000Z', periodEnd: '2027-12-29T00:00:00.000Z' }));
  assert.equal(response.status, 200);
  assert.equal((await store.getSubscription('user_owner')).currentPeriodEnd.toISOString().slice(0, 10), '2027-12-29');
});

test('a cancellation is recorded, and the plan survives until the period ends', async () => {
  const response = await webhook({ id: 'evt_cancel_1', type: 'subscription.canceled', data: { status: 'canceled', metadata: { ...SUBSCRIPTION, cancelAtPeriodEnd: true } } });
  assert.equal(response.status, 200);
  assert.equal((await store.getSubscription('user_owner')).cancelAtPeriodEnd, true);
  assert.equal((await billing.getBillingSummary('user_owner')).subscriptionActive, true, 'the plan still works until the period ends');
});

test('the end of the subscription takes the plan away and returns the account to free credits', async () => {
  const response = await webhook({ id: 'evt_end_1', type: 'subscription.expired', data: { status: 'canceled', metadata: SUBSCRIPTION } });
  assert.equal(response.status, 200);
  assert.equal((await billing.getBillingSummary('user_owner')).subscriptionActive, false);
  const entitlement = await credits.entitlement('user_owner');
  assert.equal(entitlement.plan, 'free');
  assert.equal(entitlement.subscriptionStatus, 'canceled');
});

test('the live gate holds: with paid billing off, no checkout is created', async () => {
  const response = await fetch(`${baseUrl}/api/billing/checkout/subscription`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan: 'pro_monthly', successUrl: 'https://intake.test/ok', cancelUrl: 'https://intake.test/no' }),
  });
  const body = await response.json().catch(() => ({}));
  assert.ok(response.status >= 400, 'the checkout is refused while live billing is off');
  assert.ok(body.error || body.message, 'and it says why');
});

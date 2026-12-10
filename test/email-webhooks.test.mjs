import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { readEmailConfig } from '../src/modules/email/config.ts';
import { createMemoryEmailStore } from '../src/modules/email/store.ts';
import {
  calderWebhookHandler, handleCalderWebhook, verifyCalderSignature, SIGNATURE_TOLERANCE_SECONDS,
} from '../src/modules/email/webhooks.ts';
import { createEmailService } from '../src/modules/email/service.ts';
import { createMemoryEmailProvider } from '../src/modules/email/providers/calder.ts';

const SECRET = 'whsec_test_secret_for_signatures';

function config(overrides = {}) {
  return readEmailConfig({
    CALDER_API_KEY: 'calder_sk_test_key',
    CALDER_FROM_EMAIL: 'hello@intake.test',
    CALDER_WEBHOOK_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost:5173',
    ...overrides,
  });
}

function event(type, emailId, extra = {}) {
  return JSON.stringify({ id: `whd_${type}_${emailId}`, type, createdAt: '2026-10-05T10:00:00.000Z', data: { emailId, ...extra } });
}

function sign(body, timestamp = NOW, secret = SECRET) {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return { 'webhook-signature': `t=${timestamp},v1=${signature}`, 'webhook-id': 'whd_1' };
}

const NOW = Math.floor(Date.now() / 1000);
const header = body => sign(body)['webhook-signature'];
const deliver = (store, body, at = NOW, config_ = config()) => handleCalderWebhook({ store, config: config_ }, body, header(body), at);

async function seedDelivery(store, { id, recipient, providerMessageId, emailType = 'welcome' }) {
  await store.createDelivery({
    id, eventId: `${emailType}:${id}`, emailType, userId: 'user-1',
    recipient, subject: 'Subject', idempotencyKey: `k-${id}`, status: 'accepted', provider: 'calder',
  });
  await store.updateDelivery(id, { providerMessageId });
}

test('signatures: only an untampered payload signed with our secret inside the window verifies', async () => {
  const body = event('email.delivered', 'em_1');
  assert.equal(verifyCalderSignature(body, header(body), SECRET, NOW).ok, true);
  assert.equal(verifyCalderSignature(body, header(body), SECRET, NOW + SIGNATURE_TOLERANCE_SECONDS).ok, true, 'the tolerance boundary is inside the window');
  assert.equal(verifyCalderSignature(body.replace('em_1', 'em_2'), header(body), SECRET, NOW).ok, false, 'tampered body');
  assert.equal(verifyCalderSignature(body, sign(body, NOW, 'whsec_wrong')['webhook-signature'], SECRET, NOW).ok, false, 'wrong secret');
  for (const [signature, at, reason] of [
    [undefined, NOW, 'missing_signature'],
    ['garbage', NOW, 'malformed_signature'],
    ['t=abc,v1=dead', NOW, 'malformed_signature'],
    [header(body), NOW + SIGNATURE_TOLERANCE_SECONDS + 1, 'stale_timestamp'],
  ]) assert.equal(verifyCalderSignature(body, signature, SECRET, at).reason, reason, String(signature));
  const unconfigured = await deliver(createMemoryEmailStore(), body, NOW, config({ CALDER_WEBHOOK_SECRET: '' }));
  assert.equal(unconfigured.status, 401, 'no secret configured means every webhook is rejected');
});

test('a delivered event updates the delivery record for that provider message', async () => {
  const store = createMemoryEmailStore();
  const provider = createMemoryEmailProvider();
  const emails = createEmailService({ provider, config: config(), store, log: () => undefined, newId: () => 'emd_fixed' });
  const outcome = await emails.send({
    type: 'welcome', to: 'reader@example.com', eventId: 'welcome:user-1', userId: 'user-1', variables: { userName: 'Ada' },
  });
  assert.equal(outcome.status, 'sent');
  assert.equal((await deliver(store, event('email.delivered', outcome.providerMessageId))).status, 200);
  const record = await store.findByProviderMessageId(outcome.providerMessageId);
  assert.equal(record?.status, 'delivered');
});

test('a hard bounce or a complaint suppresses the address so Intake stops mailing it', async () => {
  for (const [type, extra, suppression, status] of [
    ['email.bounced', { bounceType: 'Permanent' }, 'bounce', 'bounced'],
    ['email.complained', {}, 'complaint', 'complained'],
  ]) {
    const store = createMemoryEmailStore();
    await seedDelivery(store, { id: 'emd_1', recipient: 'reader@example.com', providerMessageId: 'em_9' });
    assert.equal((await deliver(store, event(type, 'em_9', extra))).status, 200);
    assert.equal(await store.isSuppressed('reader@example.com'), suppression, type);
    assert.equal((await store.findByProviderMessageId('em_9'))?.status, status, type);

    const provider = createMemoryEmailProvider();
    const emails = createEmailService({ provider, config: config(), store, log: () => undefined });
    const outcome = await emails.send({ type: 'welcome', to: 'reader@example.com', eventId: 'later', userId: 'user-9', variables: {} });
    assert.equal(outcome.status, 'skipped', `${type}: a suppressed address is never sent to again`);
    assert.equal(outcome.reason, 'suppressed');
    assert.equal(provider.sent.length, 0);
  }
});

test('a replayed delivery id is acknowledged but applied once', async () => {
  const store = createMemoryEmailStore();
  const deliveries = [];
  const wrapped = {
    ...store,
    async updateDelivery(id, update) { deliveries.push([id, update.status]); return store.updateDelivery(id, update); },
  };
  await seedDelivery(store, { id: 'emd_3', recipient: 'reader@example.com', providerMessageId: 'em_3' });
  const body = event('email.delivered', 'em_3');
  const first = await deliver(wrapped, body);
  const second = await deliver(wrapped, body, NOW + 5);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true, 'replays answer 200 so Calder stops retrying');
  assert.equal(deliveries.filter(([, status]) => status === 'delivered').length, 1, 'state changed exactly once');
});

test('an unknown message is acknowledged without change, and malformed JSON is rejected', async () => {
  const store = createMemoryEmailStore();
  assert.equal((await deliver(store, event('email.delivered', 'em_unknown'))).status, 200);
  assert.equal((await store.stats(new Date(0), new Date())).delivered, 0);
  const rejected = await deliver(store, '{"id":');
  assert.equal(rejected.status, 400);
  assert.equal(rejected.reason, 'invalid_payload');
});

test('the mounted route verifies raw bytes before parsing', async () => {
  const store = createMemoryEmailStore();
  const app = express();
  app.post('/api/webhooks/calder', calderWebhookHandler({ store, config: config() }));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/webhooks/calder`;

  try {
    const body = event('email.sent', 'em_4');
    const good = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', ...sign(body) }, body });
    assert.equal(good.status, 200);
    assert.deepEqual(await good.json(), { ok: true, ignored: true }, 'an event for an unknown message is still accepted');

    const forged = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'webhook-signature': 't=1760000000,v1=deadbeef' }, body });
    assert.equal(forged.status, 401);
    assert.deepEqual(await forged.json(), { ok: false, error: 'Invalid signature.' });

    const oversized = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...sign(body) },
      body: JSON.stringify({ id: 'x', type: 'email.sent', data: { emailId: 'a'.repeat(70_000) } }),
    });
    assert.equal(oversized.status, 413);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

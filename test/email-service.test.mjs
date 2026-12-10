import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEmailConfig } from '../src/modules/email/config.ts';
import { createCalderProvider, createMemoryEmailProvider } from '../src/modules/email/providers/calder.ts';
import { createEmailService, idempotencyKeyFor } from '../src/modules/email/service.ts';
import { createMemoryEmailStore } from '../src/modules/email/store.ts';
import { renderEmail } from '../src/modules/email/templates.ts';

const ENV = {
  CALDER_API_KEY: 'calder_sk_test_abcdefghijklmnop',
  CALDER_FROM_EMAIL: 'hello@intake.test',
  BETTER_AUTH_URL: 'http://localhost:5173',
};
const REQUEST = { type: 'otp', to: 'user@example.com', eventId: 'challenge-1', userId: 'user-1', variables: { otpCode: '123456' } };
const NOTE = { type: 'admin_message', to: 'ada@example.com', eventId: 'note-1', variables: { adminSubject: 'A note', adminBody: 'Hello.' } };

const config = (overrides = {}) => readEmailConfig({ ...ENV, ...overrides });

/** Records requests and replays scripted responses; the last one repeats. */
function fakeFetch(...responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    const resolved = typeof next === 'function' ? next(init) : next;
    if (resolved instanceof Error) throw resolved;
    return resolved;
  };
  return { impl, calls };
}

/** A factory: a Response body can only be read once, and the adapter reads it on every attempt. */
const json = (body, status = 202) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(responses, { config: config_ = config(), store = createMemoryEmailStore() } = {}) {
  const fetch = fakeFetch(...[responses].flat());
  const provider = createCalderProvider({ config: config_, fetchImpl: fetch.impl, sleep: async () => undefined, random: () => 0.5, now: () => 0 });
  const service = createEmailService({ provider, config: config_, store, log: () => undefined });
  return { service, store, calls: fetch.calls, body: (index = 0) => JSON.parse(fetch.calls[index].init.body) };
}

/** Send one request with a queued-OK provider and return the outcome and the JSON body Calder saw. */
async function sendOnce(request, overrides = {}, receipt = { id: 'em_1', status: 'queued' }) {
  const world = setup(json(receipt), { config: config(overrides) });
  const outcome = await world.service.send(request);
  return { outcome, body: world.body() };
}

test('config: Calder by default, not configured without credentials, and bad keys are refused', () => {
  assert.equal(readEmailConfig({}).provider, 'calder');
  assert.equal(readEmailConfig({}).configured, false);
  assert.equal(config().configured, true);
  assert.throws(() => readEmailConfig({ ...ENV, CALDER_API_KEY: 'whsec_abcdef' }), /webhook signing secret/);
  assert.throws(() => readEmailConfig({ ...ENV, CALDER_API_KEY: 'change-me' }), /placeholder/);
  assert.throws(() => readEmailConfig({ ...ENV, EMAIL_PROVIDER: 'resend' }), /EMAIL_PROVIDER/);
});

test('config: sender defaults, overrides and validation', () => {
  const base = config();
  assert.equal(base.welcomeFromEmail, 'daniel@intake.calder.click');
  assert.equal(base.welcomeFromName, 'Daniel from Intake');
  assert.equal(base.welcomeReplyTo, 'daniel@intake.calder.click');
  assert.equal(base.announcementFromEmail, 'hello@intake.test', 'falls back rather than inventing an address');
  assert.equal(base.announcementFromName, 'The Intake Team');
  assert.equal(config({ CALDER_WELCOME_FROM_EMAIL: 'me@example.com' }).welcomeFromEmail, 'me@example.com');
  assert.equal(config({ CALDER_WELCOME_REPLY_TO: 'team@example.com' }).welcomeReplyTo, 'team@example.com');
  const own = config({ CALDER_ANNOUNCEMENT_FROM_EMAIL: 'hello@intake.calder.click', CALDER_ANNOUNCEMENT_FROM_NAME: 'Intake' });
  assert.equal(own.announcementFromEmail, 'hello@intake.calder.click');
  assert.equal(own.announcementFromName, 'Intake');
  for (const key of ['CALDER_WELCOME_FROM_EMAIL', 'CALDER_ANNOUNCEMENT_FROM_EMAIL']) {
    assert.throws(() => config({ [key]: 'not-an-email' }), new RegExp(key));
  }
});

test('config: the logo comes from a configured origin and there is no social account', () => {
  // A mail client has no page to resolve a relative logo URL against.
  assert.equal(config({ INTAKE_ASSET_BASE_URL: 'https://intake.calder.click/brand/' }).assetBaseUrl, 'https://intake.calder.click');
  assert.equal(config().assetBaseUrl, 'http://localhost:5173', 'falls back to the app origin in development');
  assert.equal(config().xUrl, undefined);
  assert.equal(config().xHandle, undefined);
});

test('sending is skipped, not faked, when Calder is not configured', async () => {
  const provider = createMemoryEmailProvider();
  const service = createEmailService({ provider, config: readEmailConfig({}), store: createMemoryEmailStore(), log: () => undefined });
  const outcome = await service.send(REQUEST);
  assert.equal(outcome.status, 'skipped');
  assert.equal(outcome.reason, 'not_configured');
  assert.equal(provider.sent.length, 0, 'nothing is silently "sent" without a provider');
});

test('a successful send carries the idempotency key, the key and a plaintext alternative', async () => {
  const { service, calls, body } = setup(json({ id: 'em_1', status: 'queued' }));
  const outcome = await service.send(REQUEST);
  assert.equal(outcome.status, 'sent');
  assert.equal(outcome.providerMessageId, 'em_1');
  assert.equal(outcome.replayed, false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/emails$/);
  assert.equal(calls[0].init.headers['idempotency-key'], 'intake:otp:challenge-1');
  assert.equal(calls[0].init.headers.authorization, 'Bearer calder_sk_test_abcdefghijklmnop');
  assert.equal(body().to, 'user@example.com');
  assert.equal(body().stream, 'transactional');
  assert.equal(body().from, 'hello@intake.test', 'OTPs use the system sender, never Daniel');
  assert.ok(body().html && body().text, 'every email carries a plaintext alternative');
});

test('idempotency keys are deterministic per business event', () => {
  assert.equal(idempotencyKeyFor('otp', 'c1'), idempotencyKeyFor('otp', 'c1'));
  assert.notEqual(idempotencyKeyFor('otp', 'c1'), idempotencyKeyFor('otp', 'c2'));
  assert.equal(idempotencyKeyFor('password_reset', 'token-hash'), 'intake:password-reset:token-hash');
});

test('a 200 replayed response is reported as a replay, not a second send', async () => {
  const { service, calls } = setup(json({ id: 'em_1', status: 'queued' }, 200));
  const outcome = await service.send(REQUEST);
  assert.equal(outcome.status, 'sent');
  assert.equal(outcome.replayed, true);
  assert.equal(calls.length, 1);
});

test('provider failures are classified, and only transient ones are retried', async () => {
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const error = (status, code, message = 'no') => json({ error: { code, message } }, status);
  const cases = [
    // [response, expected Intake code, retried?]
    [error(500, 'internal_error', 'boom'), 'email_provider_unavailable', true],
    [error(429, 'rate_limit_error', 'slow down'), 'email_provider_rate_limited', true],
    [abort, 'email_timeout', true],
    [error(403, 'organization_sending_unavailable'), 'email_provider_unavailable', true],
    [error(400, 'validation_error'), 'email_validation_error', false],
    [error(401, 'authentication_error'), 'email_provider_authentication_failed', false],
    [error(422, 'suppressed'), 'email_suppressed', false],
    [error(429, 'plan_limit_reached'), 'email_quota_exceeded', false],
    [error(403, 'domain_not_verified'), 'email_sender_not_verified', false],
  ];
  for (const [response, expected, retryable] of cases) {
    const { service, calls } = setup(response);
    const outcome = await service.send(REQUEST);
    assert.equal(outcome.status, 'failed', expected);
    assert.equal(outcome.errorCode, expected);
    assert.equal(outcome.retryable, retryable, `${expected} retryability`);
    assert.equal(calls.length, retryable ? 3 : 1, `${expected} attempts are bounded by EMAIL_MAX_ATTEMPTS`);
  }
});

test('the timeout includes a stalled response body, not just the HTTP headers', async () => {
  const config_ = { ...config(), timeoutMs: 20, maxAttempts: 2 };
  const { service, calls } = setup(() => new Response(new ReadableStream({ start() {} }), { status: 202 }), { config: config_ });
  const outcome = await service.send(REQUEST);
  assert.equal(outcome.errorCode, 'email_timeout');
  assert.equal(outcome.retryable, true);
  assert.equal(calls.length, 2);
});

test('an invalid or suppressed recipient never reaches Calder', async () => {
  const invalid = setup(json({ id: 'em_1' }));
  const bad = await invalid.service.send({ ...REQUEST, to: 'not-an-email' });
  assert.equal(bad.status, 'failed');
  assert.equal(bad.errorCode, 'email_invalid_recipient');
  assert.equal(invalid.calls.length, 0);

  const store = createMemoryEmailStore();
  await store.suppress('user@example.com', 'bounce', 'calder:email.bounced');
  const suppressed = setup(json({ id: 'em_1' }), { store });
  const skipped = await suppressed.service.send(REQUEST);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'suppressed');
  assert.equal(suppressed.calls.length, 0, 'Intake never mails a known-bad address');
});

test('a failed send retry updates one canonical delivery, and accepted events replay locally', async () => {
  const { service, store, calls } = setup(
    [json({ error: { code: 'internal_error' } }, 503), json({ id: 'em_retry', status: 'queued' })],
    { config: { ...config(), maxAttempts: 1 } },
  );
  const failed = await service.send(REQUEST);
  assert.equal(failed.status, 'failed');
  const retried = await service.send(REQUEST);
  assert.equal(retried.status, 'sent');
  assert.equal(retried.deliveryId, failed.deliveryId);
  assert.equal(store.deliveries.length, 1);
  assert.equal(store.deliveries[0].providerMessageId, 'em_retry');
  assert.equal(store.deliveries[0].status, 'accepted');
  assert.equal(store.deliveries[0].subject, 'Your Intake verification code', 'OTP subjects in the audit table contain no code');
  assert.equal((await service.send(REQUEST)).replayed, true);
  assert.equal(calls.length, 2, 'accepted events never need another provider call');
});

test('template aliases are opt-in and never replace Intake-rendered content', async () => {
  // The receipt carries no status here, which exercises the adapter's fallback.
  const { body } = await sendOnce(REQUEST, { CALDER_TEMPLATE_OTP: 'intake-otp' }, { id: 'em_1' });
  assert.equal(body.template, 'intake-otp');
  assert.equal(body.variables.otpCode, '123456');
  assert.ok(body.html.includes('123456'), 'Intake still renders its own copy');
});

test('the sender: welcome and personal notes come from Daniel, everything else from the product address', async () => {
  const welcome = await sendOnce({ type: 'welcome', to: 'ada@example.com', eventId: 'welcome-1', userId: 'user-1', variables: { userName: 'Ada', dashboardUrl: 'https://intake.example/app' } });
  assert.equal(welcome.outcome.status, 'sent');
  assert.equal(welcome.body.from, 'daniel@intake.calder.click');
  assert.equal(welcome.body.reply_to, 'daniel@intake.calder.click', 'replies to welcome land with a human');
  // Calder takes a bare address; display names live on the sender identity in its dashboard.
  assert.equal(welcome.body.fromName, undefined);

  const overrides = { CALDER_ANNOUNCEMENT_FROM_EMAIL: 'hello@intake.calder.click', CALDER_WELCOME_FROM_EMAIL: 'daniel@intake.calder.click' };
  const cases = [[undefined, 'hello@intake.test'], ['team', 'hello@intake.calder.click'], ['personal', 'daniel@intake.calder.click']];
  for (const [sender, from] of cases) {
    const { body } = await sendOnce({ ...NOTE, eventId: `note-${sender}`, ...(sender ? { sender } : {}) }, overrides);
    assert.equal(body.from, from, `sender ${sender}`);
    assert.equal('from_name' in body, false);
    if (sender === 'personal') assert.equal(body.reply_to, 'daniel@intake.calder.click', 'replies reach Daniel, not a queue');
  }
});

test('list mail rides the transactional stream until the broadcast flag is set', async () => {
  // Calder has no broadcast route yet; asking for `campaign` would fail the send outright.
  const announcement = { type: 'launch_announcement', to: 'ada@example.com', eventId: 'launch-1', variables: { marketingUrl: 'https://intake.example' } };
  const cases = [
    [{}, announcement, 'transactional'],
    [{}, NOTE, 'transactional'],
    [{ CALDER_BROADCAST_ENABLED: 'true' }, announcement, 'campaign'],
    [{ CALDER_BROADCAST_ENABLED: 'true' }, REQUEST, 'transactional'],
  ];
  for (const [overrides, request, stream] of cases) {
    const { outcome, body } = await sendOnce(request, overrides);
    assert.equal(outcome.status, 'sent');
    assert.equal(body.stream, stream, `${request.type} with ${JSON.stringify(overrides)}`);
  }
});

test('every template renders HTML and plaintext with no undefined placeholders', () => {
  for (const type of ['otp', 'password_reset', 'welcome', 'security_password_changed', 'security_email_changed', 'security_new_sign_in', 'security_google_connected', 'security_google_disconnected', 'provider_connection_added', 'provider_connection_removed', 'credits_low']) {
    const email = renderEmail(type, {
      userName: 'Ada', otpCode: '123456', expiryMinutes: '10', resetUrl: 'https://intake.test/reset?token=SECRET',
      newEmail: 'new@example.com', previousEmail: 'old@example.com', timestamp: '5 Oct 2026, 10:00 UTC',
      providerName: 'Google Forms', accountLabel: 'ada@example.com', remaining: '2', resetAt: '2026-10-06T00:00:00.000Z',
    });
    assert.ok(email.subject.length > 0, `${type} subject`);
    assert.match(email.html, /<html/, `${type} html`);
    assert.ok(email.text.length > 40, `${type} plaintext`);
    for (const bad of ['undefined', '[object Object]']) {
      assert.ok(!email.html.includes(bad) && !email.text.includes(bad), `${type} renders no ${bad}`);
    }
  }
});

test('the OTP email states the code and the expiry in both parts', () => {
  const email = renderEmail('otp', { otpCode: '456789', expiryMinutes: '10' });
  assert.match(email.html, /456789/);
  assert.match(email.html, /10 minutes/);
  assert.match(email.text, /456789/);
});

test('emails link to Intake and never name the Calder infrastructure', () => {
  const email = renderEmail('password_reset', { resetUrl: 'https://intake.test/auth/reset-password?token=abc' });
  assert.match(email.html, /https:\/\/intake\.test\/auth\/reset-password/);
  // Intake's own domain (intake.calder.click) is allowed; nothing else may say "Calder".
  for (const part of [email.html, email.text]) assert.ok(!/calder/i.test(part.replaceAll('intake.calder.click', '')));
});

test('the service exposes reconciliation status without sending anything', async () => {
  // GET returns the documented `{ data }` envelope; POST returns the send receipt.
  const { service } = setup(init => (init?.method === 'GET'
    ? json({ data: { id: 'em_1', status: 'delivered', updatedAt: '2026-10-05T10:00:00.000Z' } }, 200)()
    : json({ id: 'em_1', status: 'queued' })()));
  assert.deepEqual(await service.status('em_1'), { providerMessageId: 'em_1', status: 'delivered', updatedAt: '2026-10-05T10:00:00.000Z' });
  assert.equal(await service.status('not-a-provider-id'), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEmailConfig } from '../src/modules/email/config.ts';
import { EmailError } from '../src/modules/email/errors.ts';
import { createMemoryOtpStore, createOtpService, OTP_MAX_ATTEMPTS, OTP_TTL_SECONDS } from '../src/modules/email/otp.ts';
import { createMemoryEmailProvider } from '../src/modules/email/providers/calder.ts';
import { createEmailService } from '../src/modules/email/service.ts';
import { createMemoryEmailStore } from '../src/modules/email/store.ts';

const HASH_KEY = 'otp-hash-key-must-be-thirty-two-chars';
const CONFIG = readEmailConfig({
  CALDER_API_KEY: 'calder_sk_test_key',
  CALDER_FROM_EMAIL: 'hello@intake.test',
  BETTER_AUTH_URL: 'http://localhost:5173',
});

function boot() {
  const provider = createMemoryEmailProvider();
  const store = createMemoryEmailStore();
  const emails = createEmailService({ provider, config: CONFIG, store, log: () => undefined });
  let now = Date.parse('2026-10-05T10:00:00Z');
  const otp = createOtpService({ store: createMemoryOtpStore({ now: () => now }), emails, hashKey: HASH_KEY, now: () => new Date(now), log: () => undefined });
  return {
    otp, provider, store,
    advance: ms => { now += ms; },
    start: (extra = {}) => otp.start({ userId: 'user-1', email: 'user@example.com', purpose: 'verify_email', ...extra }),
    verify: async (code, userId = 'user-1', purpose = 'verify_email') => otp.verify({ userId, purpose, code }),
    /** The code is only ever visible in the email that was sent. */
    code: () => {
      const match = provider.sent.at(-1).html.match(/letter-spacing:\.42em[^>]*>(\d{6})</);
      assert.ok(match, 'the rendered email contains the code');
      return match[1];
    },
  };
}

test('a challenge emails a six-digit code to the normalised address, stores no plaintext, and verifies once', async () => {
  const { provider, store, start, verify, code } = boot();
  assert.equal((await start({ email: 'User@Example.com' })).status, 'sent');
  assert.equal(provider.sent.length, 1);
  assert.equal(provider.sent[0].to, 'user@example.com', 'the recipient is normalised');
  const sent = code();
  assert.match(sent, /^\d{6}$/);
  assert.ok(!JSON.stringify(store.deliveries).includes(sent), 'the code is not persisted with the delivery record');
  for (const wrong of ['000000', '999999'].filter(value => value !== sent)) assert.equal((await verify(wrong)).status, 'invalid');
  assert.equal((await verify(sent)).status, 'verified');
  assert.equal((await verify(sent)).status, 'missing', 'a used code cannot be replayed');
});

test('wrong codes are counted and lock the challenge after the attempt limit', async () => {
  const { start, verify } = boot();
  await start();
  for (let attempt = 1; attempt < OTP_MAX_ATTEMPTS; attempt += 1) {
    const result = await verify('111111');
    assert.equal(result.status, 'invalid');
    assert.equal(result.attemptsRemaining, OTP_MAX_ATTEMPTS - attempt);
  }
  assert.equal((await verify('111111')).status, 'locked', 'the final wrong guess exhausts the challenge');
  assert.equal((await verify('111111')).status, 'missing');
});

test('a challenge expires and cannot be confirmed afterwards', async () => {
  const { start, verify, code, advance } = boot();
  await start();
  const sent = code();
  advance((OTP_TTL_SECONDS + 1) * 1000);
  assert.equal((await verify(sent)).status, 'expired');
});

test('resending is rate limited, then issues a fresh code that invalidates the old one', async () => {
  const { provider, start, verify, code, advance } = boot();
  assert.equal((await start()).status, 'sent');
  const oldCode = code();
  const tooSoon = await start();
  assert.equal(tooSoon.status, 'cooldown');
  assert.ok(tooSoon.retryAfterSeconds > 0);
  assert.equal(provider.sent.length, 1, 'a resend inside the cooldown sends nothing');

  advance(61_000);
  assert.equal((await start()).status, 'sent');
  assert.equal(provider.sent.length, 2);
  const newCode = code();
  assert.notEqual(newCode, oldCode);
  assert.equal((await verify(oldCode)).status, 'invalid', 'only the newest code is valid');
  assert.equal((await verify(newCode)).status, 'verified');
});

test('the hourly send ceiling stops a flood of codes', async () => {
  const { provider, start, advance } = boot();
  for (let index = 0; index < 5; index += 1) {
    advance(61_000);
    assert.equal((await start()).status, 'sent', `send ${index + 1}`);
  }
  advance(61_000);
  assert.equal((await start()).status, 'send_limit');
  assert.equal(provider.sent.length, 5);
});

test('codes are scoped to the user and the purpose', async () => {
  const { start, verify, code } = boot();
  await start();
  const sent = code();
  assert.equal((await verify(sent, 'user-2')).status, 'missing');
  assert.equal((await verify(sent, 'user-1', 'email_change')).status, 'missing');
  assert.equal((await verify(sent)).status, 'verified');
});

test('each challenge email is idempotent on the challenge id', async () => {
  const { provider, start } = boot();
  await start({ eventId: 'fixed-event' });
  assert.equal(provider.sent[0].idempotencyKey, 'intake:otp:fixed-event');
});

test('a delivery failure is reported honestly, and the hash key must be strong', async () => {
  const provider = createMemoryEmailProvider();
  provider.failWith(new EmailError('email_provider_unavailable', 'down', { retryable: true }));
  const emails = createEmailService({ provider, config: CONFIG, store: createMemoryEmailStore(), log: () => undefined });
  const otp = createOtpService({ store: createMemoryOtpStore(), emails, hashKey: HASH_KEY, log: () => undefined, now: () => new Date() });
  const result = await otp.start({ userId: 'user-1', email: 'user@example.com', purpose: 'verify_email' });
  assert.equal(result.status, 'delivery_failed');
  assert.equal(result.retryable, true);
  assert.throws(() => createOtpService({ store: createMemoryOtpStore(), emails, hashKey: 'short' }), /at least 32/);
});

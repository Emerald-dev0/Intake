import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORM_ERROR_STATUS, statusFor, toFailureBody } from '../src/modules/forms/errors.ts';
import { createFormLogger, newRequestId, sanitizeLogFields } from '../src/modules/forms/logging.ts';
import { planGoogleForm } from '../src/modules/forms/providers/google/plan.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';
import { EXAMPLE_SPECIFICATION, FORM_ERROR_CODES } from '../src/shared/forms.ts';
import { createWorld, form, shortText } from './helpers/forms-harness.mjs';

const SECRET_KEYS = ['accessToken', 'refresh_token', 'clientSecret', 'Authorization', 'cookie', 'codeVerifier', 'ciphertext', 'apiKey'];

test('log fields are cleaned: secret keys masked, strings bounded and redacted, non-scalars dropped', () => {
  const safe = sanitizeLogFields({
    ...Object.fromEntries(SECRET_KEYS.map(key => [key, `${key}_SHOULD_NOT_LEAK`])),
    requestId: 'req_1', count: 3, ratio: Number.NaN, ok: true, nothing: null, skipped: undefined,
    message: 'line one\nline two\u0000 access_token=abc123 postgresql://user:pass@host/db',
    long: 'x'.repeat(1000),
    codes: Array.from({ length: 40 }, (_, index) => `code_${index}`),
    nested: { token: 'x' }, fn: () => 1, sym: Symbol('s'),
  });
  for (const key of SECRET_KEYS) assert.equal(safe[key], '[redacted]', key);
  for (const key of ['skipped', 'nested', 'fn', 'sym']) assert.equal(key in safe, false, `${key} is dropped`);
  assert.deepEqual([safe.ratio, safe.count, safe.ok, safe.nothing], [null, 3, true, null]);
  assert.equal(safe.long.length, 300);
  assert.equal(safe.codes.length, 20);
  assert.equal(/[\u0000-\u001f]/.test(safe.message), false, 'no control characters, so a log line cannot be forged');
  assert.equal(safe.message.includes('abc123') || safe.message.includes('pass@host'), false);
  assert.match(safe.message, /\[redacted/);
});

test('the logger writes one JSON object per event with a level that matches its severity', () => {
  const lines = [];
  const log = createFormLogger((line, level) => lines.push({ line, level }));
  const events = ['started', 'provider_request', 'completed', 'validation_failed', 'rejected', 'provider_failed', 'persist_failed'];
  for (const event of events) log(`form.create.${event}`, { requestId: 'req_1' });
  assert.deepEqual(lines.map(item => item.level), ['info', 'info', 'info', 'warn', 'warn', 'error', 'error']);
  for (const { line } of lines) {
    const parsed = JSON.parse(line);
    assert.equal(parsed.requestId, 'req_1');
    assert.match(parsed.event, /^form\.create\./);
    assert.ok(!Number.isNaN(Date.parse(parsed.time)));
    assert.equal(line.includes('\n'), false);
  }
});

test('request ids are opaque, url-safe and unique', () => {
  const ids = new Set(Array.from({ length: 2000 }, () => newRequestId()));
  assert.equal(ids.size, 2000);
  for (const id of ids) assert.match(id, /^req_[A-Za-z0-9_-]{12}$/);
});

test('every error code has exactly one HTTP status, and only a missing Intake session is a 401', () => {
  assert.deepEqual([...FORM_ERROR_CODES].sort(), Object.keys(FORM_ERROR_STATUS).sort());
  for (const code of FORM_ERROR_CODES) assert.ok(statusFor(code) >= 400 && statusFor(code) < 600, code);
  assert.deepEqual(FORM_ERROR_CODES.filter(code => statusFor(code) === 401), ['not_authenticated'], 'a provider problem never looks like being signed out');
  for (const [code, status] of [['provider_not_connected', 409], ['provider_reauthorization_required', 409], ['validation_failed', 422], ['provider_not_supported', 501]]) {
    assert.equal(statusFor(code), status, code);
  }
});

test('a failure body carries only what was set, and never the server-only account id', () => {
  assert.deepEqual(toFailureBody({ code: 'forbidden', message: 'No.' }, 'req_1'), { error: 'No.', code: 'forbidden', requestId: 'req_1' });
  const full = toFailureBody({
    code: 'provider_rejected', message: 'Rejected.', issues: [{ code: 'x', path: 'p', message: 'm' }], provider: 'google',
    stage: 'add_questions', outcome: 'partial', retryable: false, detail: 'Invalid value',
    partialForm: { providerFormId: 'abc12345', editUrl: null, state: 'unpublished' },
  }, 'req_2');
  assert.deepEqual(Object.keys(full).sort(), ['code', 'error', 'issues', 'outcome', 'partialForm', 'provider', 'requestId', 'retryable', 'stage'], 'detail is never serialized to clients');
  assert.equal(toFailureBody({ code: 'forbidden', message: 'x', issues: [] }, 'r').issues, undefined, 'empty issue lists are omitted');
});

test('a missing table is reported as storage_unavailable, any other write failure as storage_failed', async () => {
  for (const [error, reason] of [[Object.assign(new Error('relation "form" does not exist'), { code: '42P01' }), 'storage_unavailable'], [new Error('connection reset'), 'storage_failed']]) {
    const world = createWorld();
    await world.connect('user-a');
    const { engine } = world.engine({ store: { save: async () => { throw error; }, listForUser: async () => [] } });
    const outcome = await engine.createForm({ userId: 'user-a', provider: 'google', specification: form([shortText('q', { title: 'Q' })]) });
    assert.equal(outcome.ok, true, 'the form exists, so the request succeeded');
    assert.equal(outcome.form.id, null);
    assert.equal(world.logs.find(entry => entry.event === 'form.create.persist_failed').reason, reason);
  }
});

test('the engine turns an unexpected exception into a safe internal_error and frees the user\'s slot', async () => {
  const world = createWorld();
  await world.connect('user-a');
  const providers = world.providers();
  providers.google = { ...providers.google, createForm: async () => { throw new RangeError('boom postgresql://u:p@h/d'); } };
  const { engine } = world.engine({ providers });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const outcome = await engine.createForm({ userId: 'user-a', provider: 'google', specification: form([shortText('q', { title: 'Q' })]) });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.error.code, 'internal_error', 'the second attempt reaches the adapter again, so the slot was released');
    assert.equal(outcome.error.retryable, false);
    assert.equal(JSON.stringify(outcome).includes('postgresql'), false);
  }
  assert.equal(JSON.stringify(world.logs).includes('postgresql'), false);
});

test('reporting a rejected token flags only that user\'s own connection, and is a no-op without one', async () => {
  const world = createWorld();
  await world.connect('user-a');
  await world.connect('user-b');
  await world.service.reportAuthorizationRejected('user-a', 'google');
  assert.equal((await world.store.getConnection('user-a', 'google')).status, 'reauthorization_required');
  assert.equal((await world.store.getConnection('user-b', 'google')).status, 'connected');
  const refused = await world.service.getAuthorizedConnection('user-a', 'google');
  assert.deepEqual([refused.ok, refused.reason], [false, 'reauthorization_required']);
  assert.equal((await world.service.getAuthorizedConnection('user-b', 'google')).ok, true);
  for (const provider of ['google', 'dropbox']) await assert.doesNotReject(world.service.reportAuthorizationRejected('nobody', provider), provider);
  assert.equal(await world.store.getConnection('nobody', 'google'), null);
});

test('the example in the workspace validates and Google can express it', () => {
  const parsed = parseFormSpecification(EXAMPLE_SPECIFICATION);
  assert.equal(parsed.ok, true);
  const planned = planGoogleForm(parsed.specification);
  assert.equal(planned.ok, true);
  assert.deepEqual(planned.plan.warnings.map(warning => warning.questionId), ['email']);
});

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import net from 'node:net';
import { createPublicDevRouter } from '../src/modules/dev/public-routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { emptyDefinition } from '../src/modules/dev/validation.ts';

/**
 * Submissions to a hosted form: only a published form accepts answers, answers are checked against
 * the live version, a retry does not double count, and unknown fields are refused.
 */

let server;
let baseUrl;
let store;
let service;
const OWNER = 'user_owner';
const NOW = () => new Date('2026-10-29T00:00:00.000Z');
const WAITLIST = '/forms/checkout-app/waitlist/submissions';

const DEFINITION = {
  ...emptyDefinition(),
  fields: [
    { id: 'email', type: 'email', label: 'Email', description: null, required: true, options: [], placeholder: null },
    { id: 'name', type: 'short_text', label: 'Name', description: null, required: false, options: [], placeholder: null },
    { id: 'size', type: 'single_choice', label: 'Team size', description: null, required: false, options: ['1-10', '11-50'], placeholder: null },
    { id: 'tags', type: 'multiple_choice', label: 'Interests', description: null, required: false, options: ['docs', 'api', 'sdk'], placeholder: null },
    { id: 'terms', type: 'checkbox', label: 'Accept the terms', description: null, required: false, options: [], placeholder: null },
  ],
};

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json };
}
const submit = (answers, headers, path = WAITLIST) => call(path, { method: 'POST', body: { answers }, headers });

/** A project with one form, published unless `publish` is false. */
async function makeForm(projectName, formName, publish = true) {
  const project = await service.createProject(OWNER, { name: projectName });
  const detail = await service.createForm(OWNER, project.id, { name: formName });
  await service.saveDefinition(OWNER, detail.form.id, DEFINITION);
  if (publish) await service.publish(OWNER, detail.form.id);
  return detail.form.id;
}

/** A second router on its own port, for options the shared one does not have. */
async function withRouter(options, fn) {
  const app = express();
  app.use('/api/dev/public', createPublicDevRouter({ store, now: NOW, ...options }));
  const local = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  try { return await fn(local.address().port); } finally { await new Promise(resolve => local.close(resolve)); }
}

before(async () => {
  store = createMemoryDevStore();
  service = new DevService({ store, now: NOW });
  await makeForm('Checkout app', 'Waitlist');
  await makeForm('Draft project', 'Secret form', false);
  const app = express();
  app.use('/api/dev/public', createPublicDevRouter({ store, now: NOW }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/dev/public`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('a published form is served; a draft is not there at all, and takes no answers', async () => {
  const published = await call('/forms/checkout-app/waitlist');
  assert.equal(published.status, 200);
  assert.equal(published.body.form.name, 'Waitlist');
  assert.equal(published.body.definition.fields.length, 5);
  assert.equal((await call('/forms/draft-project/secret-form')).status, 404, 'a draft is not even confirmed to exist');
  assert.equal((await submit({ email: 'a@b.co' }, {}, '/forms/draft-project/secret-form/submissions')).status, 404);
});

test('a submission is accepted and stored against the published version', async () => {
  const response = await submit(
    { email: 'someone@example.com', name: 'Sam', size: '11-50', tags: ['api', 'sdk'], terms: true },
    { referer: 'https://example.com/pricing', 'user-agent': 'Mozilla/5.0' },
  );
  assert.equal(response.status, 201);
  assert.ok(response.body.submission.id);
  const stored = store.dump().submissions;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].answers.email, 'someone@example.com');
  assert.deepEqual(stored[0].answers.tags, ['api', 'sdk']);
  assert.equal(stored[0].answers.terms, true);
  assert.equal(stored[0].source.referrer, 'https://example.com/pricing');
  assert.equal(stored[0].source.userAgent, 'Mozilla/5.0');
});

test('invalid answers are refused with the field named, and nothing is stored', async () => {
  const tooMany = { email: 'a@b.co' };
  for (let index = 0; index < 60; index += 1) tooMany[`extra_${index}`] = 'value';
  const cases = [
    ['missing required answer', { name: 'Sam' }, 'email'],
    ['not an option', { email: 'a@b.co', size: '500-1000' }, 'size'],
    ['a field the form does not have', { email: 'a@b.co', secret: 'extra' }, 'secret'],
    ['not an email', { email: 'not-an-email' }, 'email'],
    ['longer than allowed', { email: 'a@b.co', name: 'x'.repeat(501) }, 'name'],
    ['more answers than questions', tooMany, 'answers'],
  ];
  const stored = store.dump().submissions.length;
  for (const [label, answers, field] of cases) {
    const response = await submit(answers);
    assert.equal(response.status, 400, label);
    assert.equal(response.body.error, 'invalid_submission', label);
    assert.ok(response.body.fieldErrors.some(error => error.field === field), `${label}: ${field} is named`);
  }
  assert.equal(store.dump().submissions.length, stored, 'nothing was stored');
});

test('the same idempotency key is the same answer, not a second one', async () => {
  const before = store.dump().submissions.length;
  const key = { 'Idempotency-Key': 'order-1234-abcd' };
  const first = await submit({ email: 'repeat@example.com' }, key);
  assert.equal(first.status, 201);
  const second = await submit({ email: 'repeat@example.com' }, key);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.submission.id, first.body.submission.id, 'the same answer comes back');
  assert.equal(store.dump().submissions.length, before + 1, 'only one row was written');
});

test('the counters move when an answer is accepted and when one is refused', async () => {
  const total = key => store.dump().usage.reduce((sum, row) => sum + row[key], 0);
  const [accepted, rejected] = [total('accepted'), total('rejected')];
  assert.equal((await submit({ email: 'counted@example.com' })).status, 201);
  assert.equal((await submit({ email: 'not-an-email' })).status, 400);
  assert.equal(total('accepted'), accepted + 1);
  assert.equal(total('rejected'), rejected + 1);
  assert.ok(store.dump().usage.some(row => row.bytes > 0), 'the bytes stored are counted');
});

test('a payload that is too large is refused before it is read', async () => {
  const response = await submit({ email: 'a@b.co', name: 'y'.repeat(40 * 1024) });
  assert.ok(response.status === 413 || response.status === 422, `the payload is refused (got ${response.status})`);
});

test('a caller over the rate limit is refused before the form is looked up', async () => {
  const rateLimiter = { consume: async () => ({ allowed: false, retryAfterSeconds: 42 }) };
  await withRouter({ rateLimiter }, async port => {
    const response = await fetch(`http://127.0.0.1:${port}/api/dev/public${WAITLIST}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: { email: 'a@b.co' } }),
    });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, 'rate_limited');
    assert.equal(response.headers.get('retry-after'), '42');
  });
});

test('a submission that stalls mid-body is cut off with a 408', async () => {
  await withRouter({ submissionTimeoutMs: 250 }, async port => {
    const body = JSON.stringify({ answers: { email: 'a@b.co' } });
    const response = await new Promise(resolve => {
      // Promise more bytes than are sent, then go quiet.
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(`POST /api/dev/public${WAITLIST} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: ${body.length + 50}\r\n\r\n${body}`);
      });
      let text = '';
      socket.on('data', chunk => { text += chunk.toString(); });
      socket.setTimeout(4000, () => { socket.destroy(); resolve(text); });
      socket.on('close', () => resolve(text));
    });
    assert.match(response, /408/);
    assert.match(response, /timeout/);
  });
});

test('a closed form stops accepting answers', async () => {
  const formId = await makeForm('Closing project', 'Closing form');
  const path = '/forms/closing-project/closing-form/submissions';
  assert.equal((await submit({ email: 'a@b.co' }, {}, path)).status, 201);
  await service.applyAction(OWNER, formId, 'close');
  assert.equal((await submit({ email: 'c@d.co' }, {}, path)).status, 404);
});

test('an answer stays as given after the form is edited and republished', async () => {
  const formId = await makeForm('Versioned project', 'Versioned form');
  await submit({ email: 'before@example.com', size: '1-10' }, {}, '/forms/versioned-project/versioned-form/submissions');
  await service.saveDefinition(OWNER, formId, { ...DEFINITION, fields: DEFINITION.fields.filter(field => field.id !== 'size') });
  await service.publish(OWNER, formId);
  const stored = store.dump().submissions.find(entry => entry.answers.email === 'before@example.com');
  assert.ok(stored.formVersionId.startsWith('dev_'));
  assert.equal(stored.answers.size, '1-10', 'the answer is kept exactly as it was given');
});

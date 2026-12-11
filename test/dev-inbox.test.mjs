import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDevRouter } from '../src/modules/dev/routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { emptyDefinition } from '../src/modules/dev/validation.ts';

/**
 * The response inbox: counts are exact, the export matches the screen, and only the owning account
 * can read the answers.
 */

let server;
let baseUrl;
let store;
let service;
let formId;

const OWNER = 'user_owner';
const STRANGER = 'user_stranger';

const DEFINITION = {
  ...emptyDefinition(),
  fields: [
    { id: 'email', type: 'email', label: 'Email', description: null, required: true, options: [], placeholder: null },
    { id: 'note', type: 'short_text', label: 'Note', description: null, required: false, options: [], placeholder: null },
  ],
};

async function call(path, { method = 'GET', userId = OWNER, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'x-test-user': userId, ...headers } });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json, text };
}

before(async () => {
  store = createMemoryDevStore();
  service = new DevService({ store, now: () => new Date('2026-10-29T00:00:00.000Z') });

  const project = await service.createProject(OWNER, { name: 'Checkout app' });
  const detail = await service.createForm(OWNER, project.id, { name: 'Waitlist' });
  formId = detail.form.id;
  await service.saveDefinition(OWNER, formId, DEFINITION);
  await service.publish(OWNER, formId);

  const submissions = [
    { email: 'ada@example.com', note: 'we use it for checkout', at: '2026-10-27T09:00:00.000Z' },
    { email: 'grace@example.com', note: '=cmd|calc', at: '2026-10-29T09:00:00.000Z' },
    { email: 'alan@example.com', note: 'nothing to say', at: '2026-10-29T18:00:00.000Z' },
  ];
  for (const { at, ...answers } of submissions) {
    await store.createSubmission({
      id: `sub_${answers.email.split('@')[0]}`, formId, formVersionId: detail.draftVersion.id, projectId: project.id,
      answers, source: {}, idempotencyKey: null, submittedAt: new Date(at),
    });
  }

  // The counters are written by the public endpoint when an answer is accepted or refused.
  await store.recordUsage({ projectId: project.id, accepted: 3, bytes: 240, day: new Date('2026-10-29T00:00:00.000Z') });

  const app = express();
  app.use('/api/dev', createDevRouter({
    service,
    store,
    // The session is resolved per request, the way the real one is.
    getSession: async req => {
      const id = req.headers['x-test-user'];
      return id ? { id: String(id), email: `${String(id)}@example.com`, name: 'Test' } : null;
    },
  }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/dev`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

const list = query => call(`/forms/${formId}/submissions${query ?? ''}`);

test('the owner sees every answer with an exact count per day', async () => {
  const response = await list();
  assert.equal(response.status, 200);
  assert.equal(response.body.total, 3);
  assert.equal(response.body.items.length, 3);
  assert.deepEqual(response.body.perDay.map(day => [day.day, day.count]), [['2026-10-27', 1], ['2026-10-29', 2]]);
});

test('another account cannot list, read, export or count the answers, and is not told they exist', async () => {
  const id = (await list()).body.items[0].id;
  for (const path of [`/forms/${formId}/submissions`, `/forms/${formId}/submissions.csv`, `/submissions/${id}`]) {
    assert.equal((await call(path, { userId: STRANGER })).status, 404, path);
  }
  const usage = await call('/usage', { userId: STRANGER });
  assert.equal(usage.status, 200);
  assert.equal(usage.body.projects.length, 0);
  assert.equal(usage.body.totals.accepted, 0);
});

test('the list pages without overlap, and the total is the whole set', async () => {
  const first = await list('?limit=2&offset=0');
  const second = await list('?limit=2&offset=2');
  assert.equal(first.body.items.length, 2);
  assert.equal(first.body.total, 3);
  assert.equal(second.body.items.length, 1);
  const firstIds = first.body.items.map(item => item.id);
  assert.ok(!second.body.items.some(item => firstIds.includes(item.id)));
});

test('search and a date window narrow the count; a nonsense date is ignored', async () => {
  const search = await list('?q=grace');
  assert.equal(search.body.total, 1);
  assert.equal(search.body.items[0].answers.email, 'grace@example.com');
  assert.equal((await list('?since=2026-10-29')).body.total, 2, 'the answer from the 27th is outside the window');
  const nonsense = await list('?since=not-a-date');
  assert.equal(nonsense.status, 200);
  assert.equal(nonsense.body.total, 3);
});

test('the export has the questions as columns, one row per answer, and neutralises formulas', async () => {
  const response = await call(`/forms/${formId}/submissions.csv`);
  assert.equal(response.status, 200);
  const lines = response.text.trim().split('\r\n');
  assert.equal(lines[0], 'Submitted at,Email,Note');
  assert.equal(lines.length, 4);
  assert.match(lines.find(line => line.includes('grace@example.com')), /'=cmd\|calc/, 'a value a spreadsheet would run is neutralised');
});

test('one answer can be read on its own by the owner', async () => {
  const id = (await list()).body.items[0].id;
  const response = await call(`/submissions/${id}`);
  assert.equal(response.status, 200);
  assert.equal(response.body.submission.id, id);
  assert.equal(response.body.form.id, formId);
});

test('the usage counters count what was accepted and what was refused', async () => {
  const response = await call('/usage');
  assert.equal(response.status, 200);
  assert.equal(response.body.windowDays, 30);
  const row = response.body.projects.find(project => project.slug === 'checkout-app');
  assert.equal(row.accepted, 3);
  assert.equal(row.rejected, 0);
  assert.ok(row.bytes > 0);
  assert.equal(response.body.totals.accepted, 3);
});

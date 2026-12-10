import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDevRouter } from '../src/modules/dev/routes.ts';
import { createPublicDevRouter } from '../src/modules/dev/public-routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { createDevNotifier } from '../src/modules/dev/notifications.ts';
import { emptyDefinition } from '../src/modules/dev/validation.ts';

/**
 * Notifications about new answers: nothing is sent without an opt-in, one notice covers a threshold
 * of answers, the same notice is never sent twice, and no email ever goes to a respondent.
 */

let server;
let baseUrl;
let store;
let service;
let sent;
let formId;
let projectId;

const DEFINITION = {
  ...emptyDefinition(),
  fields: [{ id: 'email', type: 'email', label: 'Email', description: null, required: true, options: [], placeholder: null }],
};

async function call(path, { method = 'GET', body, userId = 'user_owner' } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': userId },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json };
}

before(async () => {
  store = createMemoryDevStore();
  service = new DevService({ store, now: () => new Date('2026-10-29T00:00:00.000Z') });

  const project = await service.createProject('user_owner', { name: 'Checkout app' });
  projectId = project.id;
  const detail = await service.createForm('user_owner', project.id, { name: 'Waitlist' });
  formId = detail.form.id;
  await service.saveDefinition('user_owner', formId, DEFINITION);
  await service.publish('user_owner', formId);

  sent = [];
  const notifier = createDevNotifier({
    store,
    emails: {
      async send(request) {
        sent.push(request);
        return { status: 'sent', messageId: `m_${sent.length}` };
      },
    },
    user: async userId => (userId === 'user_owner' ? { id: userId, email: 'owner@example.com', name: 'Owner' } : null),
    publicOrigin: 'https://intake.test',
    now: () => new Date('2026-10-29T00:00:00.000Z'),
  });

  const app = express();
  app.use('/api/dev/public', createPublicDevRouter({ store, notify: input => notifier.answersReceived(input) }));
  app.use('/api/dev', createDevRouter({
    service,
    store,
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

const answer = email => call('/public/forms/checkout-app/waitlist/submissions', { method: 'POST', body: { answers: { email } } });
const setPreference = body => call(`/projects/${projectId}/notifications`, { method: 'PUT', body });
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('the preference is off by default, and an answer then sends nothing', async () => {
  const response = await call(`/projects/${projectId}/notifications`);
  assert.equal(response.status, 200);
  assert.equal(response.body.mode, 'off');
  sent = [];
  assert.equal((await answer('someone@example.com')).status, 201);
  await settle();
  assert.equal(sent.length, 0, 'no email without an opt-in');
});

test('a preference can be set by the owner only, and a bad one is refused', async () => {
  const response = await setPreference({ mode: 'threshold', threshold: 3 });
  assert.equal(response.status, 200);
  assert.equal(response.body.mode, 'threshold');
  assert.equal(response.body.threshold, 3);
  assert.equal((await call(`/projects/${projectId}/notifications`, { userId: 'user_stranger' })).status, 404);
  assert.equal((await setPreference({ mode: 'whenever', threshold: 3 })).status, 400);
});

test('reaching the threshold sends one notice to the owner, never to a respondent', async () => {
  sent = [];
  for (let index = 0; index < 3; index += 1) assert.equal((await answer(`person${index}@example.com`)).status, 201);
  await settle();
  assert.equal(sent.length, 1, 'three answers, one notice');
  assert.equal(sent[0].type, 'dev_answers_received');
  assert.equal(sent[0].to, 'owner@example.com');
  assert.match(sent[0].eventId, /^dev-answers:/);
  assert.equal(sent[0].variables.answerCount, '3');
});

test('the counter resets after a notice, so the same notice is not sent twice', async () => {
  sent = [];
  await answer('later@example.com');
  await settle();
  assert.equal(sent.length, 0, 'one answer is not enough for the threshold of three');
  for (let index = 0; index < 2; index += 1) await answer(`more${index}@example.com`);
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].variables.answerCount, '3');
});

test('turning the preference off stops the notices', async () => {
  await setPreference({ mode: 'off' });
  sent = [];
  for (let index = 0; index < 4; index += 1) await answer(`quiet${index}@example.com`);
  await settle();
  assert.equal(sent.length, 0);
});

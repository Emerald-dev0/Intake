import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDevRouter } from '../src/modules/dev/routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { createAiOperationRunner } from '../src/modules/ai/operations.ts';
import { createCreditService } from '../src/modules/credits/service.ts';
import { createMemoryCreditStore } from '../src/modules/credits/ledger.ts';
import { costForFormCreation } from '../src/modules/credits/pricing.ts';
import { proposalToFields, readProposal } from '../src/modules/dev/compose.ts';
import { DEV_FORM_TEMPLATES } from '../src/web/lib/dev-templates.ts';

/**
 * Writing a hosted form's questions from one sentence. It goes through the one credit service at
 * the listed price; a model failure or a clarifying question costs nothing; a retry lands on the same
 * form; and the result is a draft the developer reads before publishing.
 */

let server;
let baseUrl;
let store;
let service;
let creditStore;
let credits;
let projectId;
let modelCalls;
const PRICE = costForFormCreation({ questionCount: 3, conditionalCount: 0 });

const READY_PROPOSAL = {
  status: 'ready',
  title: 'Beta application',
  description: 'Tell us about your product.',
  fields: [
    { label: 'Your name', description: '', type: 'short_text', required: true, options: [] },
    { label: 'Email address', description: '', type: 'email', required: true, options: [] },
    { label: 'Team size', description: 'Roughly how many people?', type: 'single_choice', required: false, options: ['Just me', '2-10', 'More'] },
  ],
  reply: 'Here are the three questions your form asks.',
};

/** Models that answer with something fixed; the working ones record what they were asked. */
const workingModel = { async propose(input) { modelCalls.push(input); return READY_PROPOSAL; } };
const clarifyingModel = {
  async propose(input) {
    return input.clarification ? READY_PROPOSAL : { status: 'needs_clarification', question: 'Which team sizes should the list have?' };
  },
};
const unsupportedModel = { async propose() { return { status: 'unsupported', explanation: 'A hosted form cannot take a file upload.' }; } };
const failingModel = { async propose() { throw Object.assign(new Error('the model did not answer'), { code: 'model_unavailable' }); } };

async function call(url, path, { body, userId = 'user_owner' } = {}) {
  const response = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': userId },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json };
}
const propose = (body, options = {}) => call(options.url ?? baseUrl, `/projects/${options.projectId ?? projectId}/forms/propose`, { body, ...options });

/** A server whose composer answers with `model`. */
async function listen(model) {
  const app = express();
  app.use('/api/dev', createDevRouter({
    service,
    store,
    getSession: async req => {
      const id = req.headers['x-test-user'];
      return id ? { id: String(id), email: `${String(id)}@example.com`, name: 'Test' } : null;
    },
    compose: { runner: createAiOperationRunner({ credits, now: () => new Date('2026-10-29T00:00:00.000Z') }), model },
  }));
  const listener = await new Promise(resolve => { const running = app.listen(0, '127.0.0.1', () => resolve(running)); });
  return { listener, url: `http://127.0.0.1:${listener.address().port}/api/dev` };
}

async function withModel(model, fn) {
  const { listener, url } = await listen(model);
  try { await fn(url); } finally { await new Promise(resolve => listener.close(resolve)); }
}

before(async () => {
  store = createMemoryDevStore();
  service = new DevService({ store, now: () => new Date('2026-10-29T00:00:00.000Z') });
  creditStore = createMemoryCreditStore();
  credits = createCreditService({ store: creditStore, now: () => new Date('2026-10-29T00:00:00.000Z') });
  projectId = (await service.createProject('user_owner', { name: 'Checkout app' })).id;
  ({ listener: server, url: baseUrl } = await listen(workingModel));
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('one sentence becomes a draft form, charged at list price and recorded in the ledger', async () => {
  modelCalls = [];
  const response = await propose({ request: 'a sign-up form for our design partners' });
  assert.equal(response.status, 201);
  assert.equal(response.body.status, 'ready');
  assert.equal(response.body.form.form.name, 'Beta application');
  assert.equal(response.body.form.form.status, 'draft', 'a draft until the developer publishes it');
  assert.equal(response.body.reply, 'Here are the three questions your form asks.');
  assert.deepEqual(response.body.cost, { ...response.body.cost, credits: PRICE, status: 'charged' });
  assert.deepEqual(modelCalls.map(input => [input.request, input.clarification]), [['a sign-up form for our design partners', undefined]], 'the model is given the sentence and nothing else');

  const fields = response.body.form.draftVersion.definition.fields;
  assert.deepEqual(fields.map(field => field.label), ['Your name', 'Email address', 'Team size']);
  assert.deepEqual(fields.map(field => field.type), ['short_text', 'email', 'single_choice']);
  assert.deepEqual(fields[2].options, ['Just me', '2-10', 'More']);
  assert.deepEqual(fields.map(field => field.required), [true, true, false]);
  assert.deepEqual(fields.map(field => field.id), ['your-name', 'email-address', 'team-size'], 'the ids are the server’s, not the model’s');

  const operations = (await creditStore.usage('user_owner')).filter(entry => entry.operationType === 'form_create');
  assert.ok(operations.some(entry => entry.outcome === 'succeeded' && entry.creditCost > 0));
});

test('a clarifying question costs nothing, and the answer finishes the job', async () => {
  await withModel(clarifyingModel, async url => {
    const first = await propose({ request: 'ask how big our teams are' }, { url });
    assert.equal(first.status, 200);
    assert.equal(first.body.status, 'needs_clarification');
    assert.match(first.body.question, /team sizes/i);
    assert.deepEqual([first.body.cost.credits, first.body.cost.status], [0, 'not_charged']);

    const second = await propose({ request: 'ask how big our teams are', clarification: 'Just me, 2-10, more' }, { url });
    assert.equal(second.status, 201);
    assert.equal(second.body.status, 'ready');
    assert.equal(second.body.cost.status, 'charged');
  });
});

test('a request the hosted form cannot do costs nothing and says why', async () => {
  await withModel(unsupportedModel, async url => {
    const response = await propose({ request: 'a form that takes a logo upload' }, { url });
    assert.equal(response.status, 200);
    assert.equal(response.body.status, 'unsupported');
    assert.match(response.body.explanation, /file upload/i);
    assert.deepEqual([response.body.cost.credits, response.body.cost.status], [0, 'not_charged']);
  });
});

test('a model failure costs nothing and writes no form', async () => {
  const before = (await service.listForms('user_owner', projectId)).length;
  await withModel(failingModel, async url => {
    const response = await propose({ request: 'a form that will never be written' }, { url });
    assert.equal(response.status, 502);
    assert.match(response.body.message, /No credits were spent/);
  });
  assert.equal((await service.listForms('user_owner', projectId)).length, before, 'no form was written');
});

test('the same proposal twice is one form and one charge', async () => {
  const body = { request: 'a form that gets retried', operationId: 'retry_test_operation_key' };
  const first = await propose(body);
  assert.equal(first.status, 201);
  const second = await propose(body);
  assert.equal(second.status, 200);
  assert.equal(second.body.form.form.id, first.body.form.form.id, 'the retry lands on the same form');
  assert.equal(second.body.cost.status, 'already_charged');
  assert.equal(second.body.cost.credits, PRICE);
  const matching = (await service.listForms('user_owner', projectId))
    .filter(form => form.sourceOperationKey === first.body.form.form.sourceOperationKey);
  assert.equal(matching.length, 1, 'there is one form, not two');
  assert.notEqual(first.body.form.form.sourceOperationKey, 'retry_test_operation_key',
    'the stored key is bound to the account, project and request, not the raw client key');
});

test('somebody else\'s project is not found, and no model is called', async () => {
  modelCalls = [];
  const other = await service.createProject('user_other', { name: 'Not yours' });
  const response = await propose({ request: 'a form in somebody else\'s project' }, { projectId: other.id });
  assert.equal(response.status, 404);
  assert.equal(modelCalls.length, 0);
});

test('an empty sentence is refused before anything happens', async () => {
  const response = await propose({ request: '   ' });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'invalid_request');
});

test('the words the model wrote are read strictly', () => {
  for (const bad of [{ status: 'ready' }, { status: 'unknown' }, { status: 'ready', title: 'x', fields: [] }]) {
    assert.throws(() => readProposal(bad), /model_invalid_output|could not read/, JSON.stringify(bad));
  }
  const parsed = readProposal(READY_PROPOSAL);
  assert.equal(parsed.status, 'ready');
  assert.equal(parsed.title, 'Beta application');
});

test('two questions with the same label do not share an identifier', () => {
  const question = { label: 'Your name', description: '', type: 'short_text', required: true, options: [] };
  const fields = proposalToFields([question, { ...question, required: false }]);
  assert.equal(fields[0].id, 'your-name');
  assert.equal(fields[1].id, 'your-name_2');
});

test('the starter templates are unique short sentences, and none asks for a password', () => {
  assert.ok(DEV_FORM_TEMPLATES.length >= 8);
  const ids = DEV_FORM_TEMPLATES.map(template => template.id);
  assert.equal(new Set(ids).size, ids.length, 'no two starters share an identifier');
  for (const template of DEV_FORM_TEMPLATES) {
    assert.ok(template.prompt.trim().length > 10, template.id);
    assert.ok(template.prompt.length <= 300, template.id);
    assert.doesNotMatch(template.prompt, /password/i, template.id);
  }
});

test('a one-credit user is refused before the model runs and no form is written', async () => {
  const userId = 'user_one_credit';
  const project = await service.createProject(userId, { name: 'One credit app' });
  await credits.charge({ userId, operationType: 'form_create', operationKey: 'drain_one_credit_user', cost: 19 });
  modelCalls = [];
  const response = await propose(
    { request: 'a sign-up form', operationId: 'one_credit_proposal_key' },
    { userId, projectId: project.id },
  );
  assert.equal(response.status, 402);
  assert.equal(modelCalls.length, 0, 'the cheapest proposal costs more than one credit');
  assert.equal((await service.listForms(userId, project.id)).length, 0);
});

test('when the actual cost exceeds the balance, no form is kept', async () => {
  const userId = 'user_short_balance';
  const project = await service.createProject(userId, { name: 'Short balance app' });
  await credits.charge({ userId, operationType: 'form_create', operationKey: 'drain_short_balance_user', cost: 17 });
  const bigModel = {
    async propose() {
      return {
        ...READY_PROPOSAL,
        title: 'Long application',
        fields: Array.from({ length: 20 }, (_, index) => ({
          label: `Question ${index + 1}`, description: '', type: 'short_text', required: true, options: [],
        })),
      };
    },
  };
  await withModel(bigModel, async url => {
    const response = await propose(
      { request: 'a very long application form', operationId: 'short_balance_proposal_key' },
      { url, userId, projectId: project.id },
    );
    assert.equal(response.status, 402, 'twenty questions cost more than the three credits left');
  });
  assert.equal((await service.listForms(userId, project.id)).length, 0, 'an unpaid form is not persisted');
  assert.equal((await credits.balance(userId)).dailyRemaining, 3, 'nothing was charged');
});

test('concurrent retries of one proposal make one form and one charge', async () => {
  const userId = 'user_concurrent_retry';
  const project = await service.createProject(userId, { name: 'Concurrent app' });
  const body = { request: 'a form that gets retried at once', operationId: 'concurrent_retry_key' };
  modelCalls = [];
  const [first, second] = await Promise.all([
    propose(body, { userId, projectId: project.id }),
    propose(body, { userId, projectId: project.id }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 201]);
  assert.equal(first.body.form.form.id, second.body.form.form.id, 'both retries land on the same form');
  assert.equal(first.body.form.draftVersion.definition.fields.length, 3);
  assert.equal(second.body.form.draftVersion.definition.fields.length, 3);
  assert.equal((await service.listForms(userId, project.id)).length, 1, 'one form, not two');
  assert.equal((await credits.balance(userId)).dailyRemaining, 20 - PRICE, 'one charge, not two and not zero');
  assert.equal(modelCalls.length, 1, 'the second retry does not burn another model call');
});

test('the same operation key with a different request is a new paid proposal', async () => {
  const userId = 'user_key_reuse';
  const project = await service.createProject(userId, { name: 'Key reuse app' });
  const first = await propose(
    { request: 'a sign-up form', operationId: 'reused_proposal_key' },
    { userId, projectId: project.id },
  );
  const second = await propose(
    { request: 'a completely different survey', operationId: 'reused_proposal_key' },
    { userId, projectId: project.id },
  );
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(second.body.form.form.id, first.body.form.form.id);
  assert.equal(second.body.cost.status, 'charged', 'different content is not free');
  assert.equal((await service.listForms(userId, project.id)).length, 2);
  assert.equal((await credits.balance(userId)).dailyRemaining, 20 - 2 * PRICE);
});

test('the same operation key in another project is a new paid proposal', async () => {
  const userId = 'user_key_other_project';
  const firstProject = await service.createProject(userId, { name: 'First project app' });
  const secondProject = await service.createProject(userId, { name: 'Second project app' });
  const body = { request: 'a sign-up form', operationId: 'shared_proposal_key' };
  const first = await propose(body, { userId, projectId: firstProject.id });
  const second = await propose(body, { userId, projectId: secondProject.id });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(second.body.form.form.id, first.body.form.form.id);
  assert.equal(second.body.cost.status, 'charged', 'a form in another project is not free');
  assert.equal((await credits.balance(userId)).dailyRemaining, 20 - 2 * PRICE);
});

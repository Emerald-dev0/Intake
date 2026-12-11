import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDevRouter } from '../src/modules/dev/routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { createAiOperationRunner } from '../src/modules/ai/operations.ts';
import { createCreditService } from '../src/modules/credits/service.ts';
import { createMemoryCreditStore } from '../src/modules/credits/ledger.ts';
import { DEV_INSIGHTS_COST } from '../src/modules/credits/pricing.ts';
import { emptyDefinition } from '../src/modules/dev/validation.ts';

/**
 * The AI summary of a form's answers. It goes through the one credit service at list price, a model
 * failure costs nothing, the same answers are never charged twice, and the counts beside the
 * summary come from the rows, not the model.
 */

let server;
let baseUrl;
let store;
let service;
let creditStore;
let formId;
let modelCalls;
const OWNER_SESSION = { id: 'user_owner', email: 'user_owner@example.com', name: 'Test' };

const DEFINITION = {
  ...emptyDefinition(),
  fields: [
    { id: 'email', type: 'email', label: 'Email', description: null, required: true, options: [], placeholder: null },
    { id: 'why', type: 'long_text', label: 'Why did you sign up', description: null, required: false, options: [], placeholder: null },
    { id: 'size', type: 'single_choice', label: 'Team size', description: null, required: false, options: ['1-10', '11-50'], placeholder: null },
  ],
};

const workingModel = {
  async summarize(input) {
    modelCalls.push(input);
    return { summary: 'People mostly talk about pricing.', highlights: ['Pricing comes up.'], caveats: [`Read ${input.answers.length} of ${input.totalAnswers} answers.`] };
  },
};

async function call(path, { userId = 'user_owner', base = baseUrl } = {}) {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': userId } });
  return { status: response.status, body: await response.json() };
}

/** A router on its own port with the given insights wiring, signed in as the owner. */
async function withInsights(insights, fn) {
  const app = express();
  app.use('/api/dev', createDevRouter({ service, store, getSession: async () => OWNER_SESSION, insights }));
  const local = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  try { await fn(`http://127.0.0.1:${local.address().port}/api/dev`); } finally { await new Promise(resolve => local.close(resolve)); }
}

/** A published form of the owner's with the given answers. */
async function makeForm(name, answerSets) {
  const project = await service.createProject('user_owner', { name: `${name} project` });
  const detail = await service.createForm('user_owner', project.id, { name });
  await service.saveDefinition('user_owner', detail.form.id, DEFINITION);
  await service.publish('user_owner', detail.form.id);
  for (const [index, answers] of answerSets.entries()) {
    await store.createSubmission({
      id: `sub_${detail.form.id}_${index}`, formId: detail.form.id, formVersionId: detail.draftVersion.id, projectId: project.id,
      answers, source: {}, idempotencyKey: null, submittedAt: new Date(`2026-10-29T0${index + 1}:00:00.000Z`),
    });
  }
  return detail.form.id;
}

before(async () => {
  store = createMemoryDevStore();
  service = new DevService({ store, now: () => new Date('2026-10-29T00:00:00.000Z') });
  creditStore = createMemoryCreditStore();
  const credits = createCreditService({ store: creditStore, now: () => new Date('2026-10-29T00:00:00.000Z') });
  formId = await makeForm('Waitlist', [
    { email: 'ada@example.com', why: 'we need pricing for checkout', size: '1-10' },
    { email: 'grace@example.com', why: 'pricing again, please', size: '11-50' },
  ]);
  const app = express();
  app.use('/api/dev', createDevRouter({
    service,
    getSession: async req => {
      const id = req.headers['x-test-user'];
      return id ? { id: String(id), email: `${String(id)}@example.com`, name: 'Test' } : null;
    },
    insights: { runner: createAiOperationRunner({ credits }), model: workingModel, cost: DEV_INSIGHTS_COST },
  }));
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/dev`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

test('a summary is charged at list price, counted from the rows, and recorded in the ledger', async () => {
  modelCalls = [];
  const response = await call(`/forms/${formId}/insights`);
  assert.equal(response.status, 200);
  assert.equal(response.body.cost.credits, DEV_INSIGHTS_COST);
  assert.equal(response.body.cost.status, 'charged');
  assert.equal(response.body.answersTotal, 2);
  assert.equal(response.body.answersRead, 2);
  assert.equal(response.body.statistics.totalResponses, 2);
  const size = response.body.statistics.questions.find(question => question.id === 'size');
  assert.deepEqual(size.choices.sort((a, b) => a.label.localeCompare(b.label)), [{ label: '1-10', count: 1 }, { label: '11-50', count: 1 }]);

  // The model sees this form's answers and nothing about the account or other forms.
  assert.equal(modelCalls.length, 1);
  assert.equal(modelCalls[0].totalAnswers, 2);
  assert.deepEqual(modelCalls[0].questions.map(question => question.id), ['email', 'why', 'size']);
  assert.equal(JSON.stringify(modelCalls[0]).includes('user_owner'), false);
  assert.equal(JSON.stringify(modelCalls[0]).includes('Waitlist project'), false);

  // Operators reconcile credits against the provider from this ledger row.
  const summary = (await creditStore.usage('user_owner')).find(row => row.operationType === 'dev_insights');
  assert.equal(summary.creditCost, DEV_INSIGHTS_COST);
  assert.equal(summary.outcome, 'succeeded');
});

test('the same answers are not charged twice', async () => {
  const fresh = await makeForm('Fresh form', [{ email: 'fresh@example.com', why: 'pricing', size: '1-10' }]);
  assert.equal((await call(`/forms/${fresh}/insights`)).body.cost.status, 'charged');
  const second = await call(`/forms/${fresh}/insights`);
  assert.equal(second.body.cost.status, 'already_charged');
  assert.equal(second.body.cost.credits, DEV_INSIGHTS_COST);
});

test('a model failure costs nothing', async () => {
  const failingModel = { async summarize() { throw Object.assign(new Error('the model did not answer'), { code: 'model_unavailable' }); } };
  const runner = createAiOperationRunner({ credits: createCreditService({ store: createMemoryCreditStore() }) });
  await withInsights({ runner, model: failingModel, cost: DEV_INSIGHTS_COST }, async base => {
    const response = await call(`/forms/${formId}/insights`, { base });
    assert.equal(response.status, 502);
    assert.match(response.body.message, /No credits were spent/);
  });
});

test('a developer with no credits is refused before the model is called', async () => {
  const brokeCredits = {
    balance: async () => ({ daily: 0, monthly: 0, subscription: 0, purchased: 0, promotion: 0 }),
    entitlement: async () => ({ plan: 'free', dailyCredits: 20, subscriptionCredits: 0, monthlyCredits: 0, purchasedCredits: 0, promotionCredits: 0, subscriptionStatus: 'none', periodStart: null, periodEnd: null }),
    assertCanAfford: async () => { throw Object.assign(new Error('You do not have enough credits for this operation.'), { code: 'insufficient_credits' }); },
    charge: async () => { throw new Error('charge should not be reached'); },
    recordUsage: async () => undefined,
    setPlan: async () => { throw new Error('not used'); },
  };
  const calls = [];
  const model = { async summarize(input) { calls.push(input); return { summary: 'x', highlights: [], caveats: [] }; } };
  await withInsights({ runner: createAiOperationRunner({ credits: brokeCredits }), model, cost: DEV_INSIGHTS_COST }, async base => {
    const response = await call(`/forms/${formId}/insights`, { base });
    assert.equal(response.status, 402);
    assert.equal(response.body.error, 'insufficient_credits');
    assert.equal(calls.length, 0, 'the model was not called');
  });
});

test('somebody else cannot summarise your answers', async () => {
  assert.equal((await call(`/forms/${formId}/insights`, { userId: 'user_stranger' })).status, 404);
});

test('a form with no answers has nothing to summarise', async () => {
  const quiet = await makeForm('Quiet form', []);
  const response = await call(`/forms/${quiet}/insights`);
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'no_answers');
});

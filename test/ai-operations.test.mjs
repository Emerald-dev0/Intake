import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiOperationRunner } from '../src/modules/ai/operations.ts';
import { createMemoryCreditStore } from '../src/modules/credits/ledger.ts';
import { createCreditService } from '../src/modules/credits/service.ts';
import { runWithModelCallCollector, newModelCallCollector } from '../src/modules/ai/usage-scope.ts';
import { createFormInterpreter } from '../src/modules/forms/interpretation/provider-interpreter.ts';
import { createGroqProvider } from '../src/modules/ai/groq.ts';
import { assessInterpretation } from '../src/modules/forms/interpretation/interpreter.ts';
import { costForFormCreation, creationComplexity } from '../src/modules/credits/pricing.ts';

const NOW = new Date('2026-10-03T09:00:00Z');
const question = (id, type = 'short_text') => ({ id, title: id, description: null, type, required: true, options: [], visibility: null });
const spec = count => ({ title: 'Registration', description: null, questions: Array.from({ length: count }, (_, index) => question(`q${index}`)) });
const ready = count => ({ status: 'ready', specification: spec(count), assumptions: [], question: null, explanation: null });
const clarify = question => ({ status: 'needs_clarification', specification: null, assumptions: [], question, explanation: null });

/** A Groq-backed interpreter whose every call returns a ready spec with the given token usage. */
function interpreterReturning(questions, totalTokens) {
  const half = totalTokens / 2;
  const provider = createGroqProvider({
    env: { GROQ_API_KEY: 'k' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(ready(questions)) } }],
      usage: { prompt_tokens: half, completion_tokens: half, total_tokens: totalTokens },
    }), { status: 200 }),
  });
  const interpreter = createFormInterpreter({ provider });
  return request => interpreter.interpret({ mode: 'new', provider: 'google', request });
}

function boot(options = {}) {
  const store = createMemoryCreditStore();
  const credits = createCreditService({ store, now: () => NOW, newId: () => `usage-${Math.random().toString(16).slice(2, 10)}` });
  const logs = [];
  let sequence = 0;
  const operations = createAiOperationRunner({
    credits, now: () => NOW, newId: () => `op-${String(++sequence).padStart(8, '0')}`, log: (event, fields) => logs.push({ event, ...fields }),
  });
  return { store, credits, operations, logs, ...(options.extra ?? {}) };
}

/** A metered creation operation, exactly as the drafts route builds it. */
function creationRun(operations, overrides = {}) {
  return {
    userId: 'user-a',
    operationType: 'form_create',
    operationKey: overrides.key ?? 'operation-key-0001',
    execute: async () => {
      const result = assessInterpretation(overrides.raw ?? ready(6));
      return result.status === 'ready'
        ? { kind: 'usable', value: result, cost: costForFormCreation(creationComplexity(result.specification)) }
        : { kind: 'no_result', value: result };
    },
  };
}

test('a usable result is charged exactly once, even when the operation makes several model calls', async () => {
  const { operations, credits, store } = boot();
  const interpret = interpreterReturning(6, 300);
  const outcome = await operations.run({
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-0002',
    execute: async () => {
      await interpret('first attempt');
      const result = assessInterpretation(await interpret('retry of the same operation'));
      return { kind: 'usable', value: result, cost: costForFormCreation(creationComplexity(result.specification)) };
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.charge.cost, 2);
  assert.equal(outcome.charge.status, 'charged');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 18, 'two model calls, one charge');
  const usage = await store.ledger('user-a');
  assert.equal(usage.filter(entry => entry.entryType === 'ai_consumption').length, 1);
});

test('a replayed operation key is never charged twice and reports the original price', async () => {
  const { operations, credits } = boot();
  const first = await operations.run(creationRun(operations));
  const second = await operations.run(creationRun(operations));
  assert.equal(first.charge.status, 'charged');
  assert.equal(second.charge.status, 'already_charged');
  assert.equal(second.charge.cost, 2);
  assert.equal((await credits.balance('user-a')).dailyRemaining, 18);
});

test('provider failures, invalid output and no-result outcomes cost nothing', async () => {
  const { operations, credits, store } = boot();
  const failing = await operations.run({
    ...creationRun(operations, { key: 'operation-key-fail' }),
    execute: async () => { throw Object.assign(new Error('groq is down'), { code: 'model_unavailable' }); },
  });
  assert.equal(failing.ok, false);
  assert.equal(failing.error.code, 'model_unavailable');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 20, 'a failed operation is never charged');

  const clarification = await operations.run({
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-clarify',
    execute: async () => ({ kind: 'no_result', value: assessInterpretation(clarify('Which options?')) }),
  });
  assert.equal(clarification.ok, true);
  assert.equal(clarification.charge.status, 'not_charged');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 20, 'a clarification is not a chargeable result');

  const usage = await store.ledger('user-a');
  assert.equal(usage.filter(entry => entry.entryType === 'ai_consumption').length, 0);
  const rows = await store.usage('user-a');
  assert.deepEqual(rows.map(row => [row.operationKey, row.outcome, row.errorCategory, row.creditCost]).sort(),
    [['operation-key-clarify', 'no_result', null, 0], ['operation-key-fail', 'failed', 'model_unavailable', 0]]);
});

test('a user who cannot afford the cheapest operation is told before any model call is made', async () => {
  const { operations, credits } = boot();
  await credits.charge({ userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-drain', cost: 20 });
  let calls = 0;
  const outcome = await operations.run({
    userId: 'user-a', operationType: 'form_edit', operationKey: 'operation-key-broke',
    execute: async () => { calls += 1; return { kind: 'usable', value: {}, cost: 1 }; },
  });
  assert.equal(calls, 0, 'the model is not called for an operation the user cannot afford');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, 'insufficient_credits');
});

test('a charge that cannot be applied withholds the result instead of giving it away', async () => {
  // Another request spends the balance while this one is running.
  const store = createMemoryCreditStore();
  const credits = createCreditService({ store, now: () => NOW });
  const operations = createAiOperationRunner({ credits, now: () => NOW });
  let calls = 0;
  const outcome = await operations.run({
    userId: 'user-race', operationType: 'form_create', operationKey: 'operation-key-race',
    execute: async () => {
      calls += 1;
      await credits.charge({ userId: 'user-race', operationType: 'form_create', operationKey: 'operation-key-other', cost: 20 });
      return { kind: 'usable', value: { spec: true }, cost: 2 };
    },
  });
  assert.equal(calls, 1);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, 'insufficient_credits');
  assert.equal((await credits.balance('user-race')).dailyRemaining, 0);
});

test('usage rows carry tokens and latency internally while the public balance exposes neither', async () => {
  const { operations, credits, store } = boot();
  const interpret = interpreterReturning(6, 100);
  await operations.run({
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-usage',
    execute: async () => {
      const result = assessInterpretation(await interpret('x'));
      return { kind: 'usable', value: result, cost: 2 };
    },
  });
  const balance = await credits.balance('user-a');
  assert.equal(JSON.stringify(balance).includes('token'), false);
  assert.equal(JSON.stringify(balance).includes('100'), false);
  assert.deepEqual(Object.keys(balance).sort(), ['availableCredits', 'dailyLimit', 'dailyRemaining', 'monthlyLimit', 'monthlyRemaining', 'nextDailyReset', 'nextMonthlyReset', 'plan', 'subscriptionStatus']);
  const rows = await store.usage('user-a');
  assert.deepEqual(rows.map(row => [row.operationType, row.creditCost]), [['form_create', 2]]);
  assert.ok(rows[0].latencyMs >= 0);
});

test('each logical operation has its own model-call scope, and scopes do not leak', async () => {
  const { operations, store } = boot();
  const interpret = interpreterReturning(3, 10);
  const outer = newModelCallCollector();
  await runWithModelCallCollector(outer, async () => {
    await interpret('outside before');
    await operations.run({
      userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-scope',
      execute: async () => ({ kind: 'usable', value: assessInterpretation(await interpret('inside the operation')), cost: 2 }),
    });
    await interpret('outside after');
  });
  assert.equal(outer.calls.length, 2, 'the surrounding scope sees exactly its own two calls');
  const usage = await store.usage('user-a');
  assert.deepEqual(usage.map(row => [row.operationType, row.totalTokens, row.creditCost]), [['form_create', 10, 2]], 'the operation records only its own call');
});


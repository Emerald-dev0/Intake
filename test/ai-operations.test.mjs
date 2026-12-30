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
    requestHash: overrides.requestHash ?? 'a'.repeat(64),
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
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-0002', requestHash: 'b'.repeat(64),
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
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-clarify', requestHash: 'c'.repeat(64),
    execute: async () => ({ kind: 'no_result', value: assessInterpretation(clarify('Which options?')) }),
  });
  assert.equal(clarification.ok, true);
  assert.equal(clarification.charge.status, 'not_charged');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 20, 'a clarification is not a chargeable result');

  const usage = await store.ledger('user-a');
  assert.equal(usage.filter(entry => entry.entryType === 'ai_consumption').length, 0);
  const rows = await store.usage('user-a');
  assert.deepEqual(rows.map(row => [row.outcome, row.errorCategory, row.creditCost]).sort(),
    [['failed', 'model_unavailable', 0], ['no_result', null, 0]]);
  assert.equal(new Set(rows.map(row => row.operationKey)).size, 2, 'each bound operation keeps its own usage row');
});

test('a user who cannot afford the cheapest operation is told before any model call is made', async () => {
  const { operations, credits } = boot();
  await credits.charge({ userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-drain', cost: 20 });
  let calls = 0;
  const outcome = await operations.run({
    userId: 'user-a', operationType: 'form_edit', operationKey: 'operation-key-broke', requestHash: 'd'.repeat(64),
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
    userId: 'user-race', operationType: 'form_create', operationKey: 'operation-key-race', requestHash: 'e'.repeat(64),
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
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-usage', requestHash: 'f'.repeat(64),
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
      userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-scope', requestHash: '1'.repeat(64),
      execute: async () => ({ kind: 'usable', value: assessInterpretation(await interpret('inside the operation')), cost: 2 }),
    });
    await interpret('outside after');
  });
  assert.equal(outer.calls.length, 2, 'the surrounding scope sees exactly its own two calls');
  const usage = await store.usage('user-a');
  assert.deepEqual(usage.map(row => [row.operationType, row.totalTokens, row.creditCost]), [['form_create', 10, 2]], 'the operation records only its own call');
});


test('reusing a charged key for different content charges again instead of returning a free result', async () => {
  const { operations, credits } = boot();
  const first = await operations.run(creationRun(operations));
  const second = await operations.run(creationRun(operations, { requestHash: '9'.repeat(64) }));
  assert.equal(first.charge.status, 'charged');
  assert.equal(second.ok, true);
  assert.equal(second.charge.status, 'charged', 'different content is a new paid operation');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 16);
});

test('reusing a charged key for a different operation type charges again', async () => {
  const { operations, credits } = boot();
  await operations.run(creationRun(operations));
  const second = await operations.run({
    userId: 'user-a', operationType: 'form_edit', operationKey: 'operation-key-0001', requestHash: 'a'.repeat(64),
    execute: async () => ({ kind: 'usable', value: { edited: true }, cost: 2 }),
  });
  assert.equal(second.ok, true);
  assert.equal(second.charge.status, 'charged');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 16);
});

test('another user reusing the same key and content pays from their own balance', async () => {
  const { operations, credits } = boot();
  await operations.run(creationRun(operations));
  const second = await operations.run({ ...creationRun(operations), userId: 'user-b' });
  assert.equal(second.ok, true);
  assert.equal(second.charge.status, 'charged');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 18);
  assert.equal((await credits.balance('user-b')).dailyRemaining, 18);
});

test('a replay whose cost differs from the original charge is withheld, not given at the old price', async () => {
  const { operations, credits } = boot();
  const first = await operations.run(creationRun(operations));
  assert.equal(first.charge.cost, 2);
  const second = await operations.run({
    ...creationRun(operations),
    execute: async () => ({ kind: 'usable', value: { bigger: true }, cost: 3 }),
  });
  assert.equal(second.ok, false);
  assert.equal(second.error.code, 'operation_key_conflict');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 18, 'no second charge and no free bigger result');
});

test('the affordability pre-check uses the minimum cost, before any model call', async () => {
  const { operations, credits } = boot();
  await credits.charge({ userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-drain-19', cost: 19 });
  let calls = 0;
  const outcome = await operations.run({
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-min-cost', requestHash: '2'.repeat(64), minimumCost: 2,
    execute: async () => { calls += 1; return { kind: 'usable', value: {}, cost: 2 }; },
  });
  assert.equal(calls, 0, 'one credit cannot buy a two-credit operation, so the model is not called');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, 'insufficient_credits');
});

test('a run without a request hash fails closed without executing or charging', async () => {
  const { operations, credits } = boot();
  let calls = 0;
  const outcome = await operations.run({
    userId: 'user-a', operationType: 'form_create', operationKey: 'operation-key-no-hash',
    execute: async () => { calls += 1; return { kind: 'usable', value: {}, cost: 2 }; },
  });
  assert.equal(calls, 0);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, 'operation_key_conflict');
  assert.equal((await credits.balance('user-a')).dailyRemaining, 20);
});

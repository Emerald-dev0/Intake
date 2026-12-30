import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFormEditEngine } from '../src/modules/forms/edit-engine.ts';
import { createMemoryFormEditDraftStore } from '../src/modules/forms/edit-memory-store.ts';
import { createPendingProvider } from '../src/modules/forms/provider.ts';
import { createAiOperationRunner } from '../src/modules/ai/operations.ts';
import { CreditError } from '../src/modules/credits/service.ts';

// A proposal the person never receives must never cost credits: the draft save happens
// before the charge, so a failed insert charges nothing and a retry charges once.

const snapshot = {
  providerFormId: 'JiLEvIgv', revisionId: 'rev-1', title: 'Workshop sign-up',
  editUrl: 'https://admin.typeform.com/form/JiLEvIgv/edit', responderUrl: null,
  items: [{
    itemId: 'name', questionId: 'name', index: 0, sectionIndex: 0, kind: 'question',
    title: 'Full name', questionType: 'short_text', required: true,
    capabilities: ['update_title', 'update_required', 'move'],
  }],
  hasSections: false, hasBranching: false, isQuiz: false,
};

function harness({ failCreates = 0, chargeError = null, failRevise = false } = {}) {
  const charges = [];
  const chargedKeys = new Set();
  const credits = {
    async assertCanAfford() {},
    async charge(input) {
      if (chargeError) throw chargeError;
      const breakdown = { daily: input.cost, monthly: 0, subscription: 0, purchased: 0, promotion: 0 };
      if (chargedKeys.has(input.operationKey)) return { status: 'already_charged', cost: input.cost, breakdown, balance: { total: 9 } };
      chargedKeys.add(input.operationKey);
      charges.push(input);
      return { status: 'charged', cost: input.cost, breakdown, balance: { total: 9 } };
    },
    async recordUsage() {},
  };
  const store = createMemoryFormEditDraftStore();
  let createsLeftToFail = failCreates;
  const drafts = {
    ...store,
    async create(input, now) {
      if (createsLeftToFail > 0) { createsLeftToFail -= 1; throw new Error('insert failed'); }
      return store.create(input, now);
    },
    // Simulates losing the version race between the engine's read and its save.
    async revise(...args) { return failRevise ? null : store.revise(...args); },
  };
  const provider = {
    ...createPendingProvider('typeform', 'not used'),
    capabilities: { createForm: true, editForm: true },
    async retrieveForm() { return { current: structuredClone(snapshot), externalAccountId: 'acct-1' }; },
    async applyEditPlan() { throw new Error('not used'); },
  };
  let nextId = 0;
  const engine = createFormEditEngine({
    providers: { google: createPendingProvider('google', 'not used'), typeform: provider, microsoft: createPendingProvider('microsoft', 'not used') },
    forms: {
      async getForUser(userId, id) {
        return userId === 'user-a' && id === 'record-1'
          ? { id, userId, provider: 'typeform', providerFormId: 'JiLEvIgv', externalAccountId: 'acct-1', responderUrl: null }
          : null;
      },
      async updateMetadata() { return true; },
      async getByProviderFormId() { return null; },
    },
    drafts,
    interpreter: {
      async interpret() {
        return { status: 'ready', summary: 'Rename the form', question: null, explanation: null,
          operations: [{ type: 'update_title', title: 'Workshop sign-up 2027' }] };
      },
    },
    operations: createAiOperationRunner({ credits }),
    now: () => new Date('2026-01-03T00:00:00.000Z'),
    newId: () => `11111111-1111-4111-8111-${String(++nextId).padStart(12, '0')}`,
    log: () => {},
  });
  return { engine, charges, store };
}

const target = { kind: 'record', formRecordId: 'record-1' };

test('a failed draft insert charges nothing, and the retry charges exactly once', async () => {
  const { engine, charges } = harness({ failCreates: 1 });
  const input = { target, request: 'rename it', operationId: 'op-rename-1' };

  const failure = await engine.interpret('user-a', input).then(() => null, error => error);
  assert.equal(failure.info.code, 'storage_unavailable');
  assert.equal(charges.length, 0, 'no charge for a proposal that never saved');

  const proposed = await engine.interpret('user-a', input);
  assert.equal(proposed.status, 'ready');
  assert.equal(charges.length, 1, 'the successful retry charges once');
  assert.equal(proposed.operationCost.status, 'charged');
});

test('a charge failure after the save does not leave a free usable draft behind', async () => {
  const { engine, store } = harness({
    chargeError: new CreditError('insufficient_credits', 'Not enough credits.'),
  });
  const failure = await engine.interpret('user-a', { target, request: 'rename it', operationId: 'op-rename-2' })
    .then(() => null, error => error);
  assert.equal(failure.info.code, 'insufficient_credits');
  assert.equal(await store.get('user-a', '11111111-1111-4111-8111-000000000001'), null,
    'the saved draft is rolled back when the charge cannot be taken');
});

test('a revise that loses the version race charges nothing', async () => {
  const { engine, charges } = harness({ failRevise: true });
  const proposed = await engine.interpret('user-a', { target, request: 'rename it', operationId: 'op-rename-3' });
  assert.equal(charges.length, 1);

  const failure = await engine.revise('user-a', {
    draftId: proposed.draft.id, version: proposed.draft.version, request: 'rename it again', operationId: 'op-rename-4',
  }).then(() => null, error => error);
  assert.equal(failure.info.code, 'edit_draft_conflict');
  assert.equal(charges.length, 1, 'the failed revise added no charge');
});

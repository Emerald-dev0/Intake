import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compileTypeformEdit, refuseUnsafeTypeformOperation, typeformEditSnapshot, typeformUnchanged, verifyTypeformEdit,
} from '../src/modules/forms/providers/typeform/edit.ts';
import { createTypeformProvider } from '../src/modules/forms/providers/typeform/adapter.ts';
import { createFormEditEngine } from '../src/modules/forms/edit-engine.ts';
import { createMemoryFormEditDraftStore } from '../src/modules/forms/edit-memory-store.ts';
import { createPendingProvider } from '../src/modules/forms/provider.ts';

// Typeform editing is a read-modify-write: the whole form goes back in one PUT, so these tests are
// about what the payload preserves, not only what changes.

const resource = () => ({
  id: 'JiLEvIgv', title: 'Workshop sign-up', type: 'form',
  settings: { language: 'en', is_public: true, autosave_progress: true, progress_bar: 'percentage',
    show_typeform_branding: true, meta: { allow_indexing: false, redirect_after_submit_url: 'https://example.test/thanks' } },
  theme: { href: 'https://api.typeform.com/themes/theme-1' },
  fields: [
    { id: 'f1', ref: 'name', title: 'Full name', type: 'short_text', properties: {}, validations: { required: true } },
    { id: 'f2', ref: 'diet', title: 'Dietary needs', type: 'long_text', properties: { description: 'Anything we should know' }, validations: { required: false } },
    { id: 'f3', ref: 'slot', title: 'Which session?', type: 'multiple_choice',
      properties: { choices: [{ label: 'Morning' }, { label: 'Afternoon' }] }, validations: { required: true } },
  ],
  logic: [],
  welcomeScreens: [{ ref: 'welcome', title: 'Workshop sign-up', properties: { show_button: true, button_text: 'Start', description: 'Sign up for the workshop.' } }],
  thankYouScreens: [{ ref: 'ty', title: 'Thanks', properties: { show_button: false } }],
  _links: { display: 'https://form.typeform.com/to/JiLEvIgv', edit: 'https://admin.typeform.com/form/JiLEvIgv/edit' },
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  workspace: { id: 'ws-1', name: 'Personal' },
});

const withLogic = () => {
  const value = resource();
  value.logic = [{ ref: 'slot', type: 'field', actions: [{ action: 'jump', details: { to: { type: 'field', value: 'diet' }, condition: { op: 'is', value: 'Morning' } } }] }];
  return value;
};

test('the snapshot advertises only what Typeform can do safely', () => {
  const snapshot = typeformEditSnapshot(resource());
  assert.deepEqual([snapshot.providerFormId, snapshot.title, snapshot.revisionId, snapshot.items.length], ['JiLEvIgv', 'Workshop sign-up', '2026-01-02T00:00:00Z', 3]);
  assert.equal(snapshot.description, 'Sign up for the workshop.', 'the visible description lives on the welcome screen');
  assert.deepEqual(snapshot.items[2].options, ['Morning', 'Afternoon']);
  for (const item of snapshot.items) {
    assert.equal(item.capabilities.includes('delete'), false, 'deleting a field destroys its answers; never offered');
    assert.equal(item.capabilities.includes('update_type'), false, 'Typeform cannot retype a field in place');
  }
  assert.equal(snapshot.items[0].capabilities.includes('move'), true, 'a form without logic can be reordered');

  const routed = typeformEditSnapshot(withLogic());
  assert.equal(routed.hasBranching, true);
  assert.equal(routed.items[0].capabilities.includes('move'), false, 'order is part of the flow when jumps exist');
  assert.equal(routed.items[2].hasRouting, true);
});

test('a compiled payload echoes everything the plan did not name', () => {
  const live = resource();
  const { payload } = compileTypeformEdit(live, {
    formId: 'JiLEvIgv', summary: 'Rename the form and make dietary needs required',
    operations: [
      { type: 'update_title', title: 'Workshop sign-up 2027' },
      { type: 'update_question', questionId: 'diet', changes: { required: true, title: 'Dietary requirements' } },
      { type: 'update_question', questionId: 'slot', changes: { options: ['Morning', 'Afternoon', 'Evening'] } },
      { type: 'add_question', question: { title: 'Anything else?', type: 'long_text', required: false } },
    ],
  });

  assert.equal(payload.title, 'Workshop sign-up 2027');
  assert.equal(payload.fields.length, 4);
  assert.deepEqual([payload.fields[0].id, payload.fields[0].ref], ['f1', 'name'], 'untouched fields keep their provider ids');
  assert.deepEqual([payload.fields[1].title, payload.fields[1].validations.required], ['Dietary requirements', true]);
  assert.equal(payload.fields[1].properties.description, 'Anything we should know', 'an unnamed property survives');
  assert.deepEqual(payload.fields[2].properties.choices, [{ label: 'Morning' }, { label: 'Afternoon' }, { label: 'Evening' }]);
  assert.equal(payload.fields[3].id, undefined, 'a new field is created by Typeform, not by Intake');

  // The parts a naive rewrite would silently drop.
  assert.deepEqual(payload.settings, live.settings);
  assert.deepEqual(payload.logic, live.logic);
  assert.deepEqual(payload.welcome_screens, live.welcomeScreens);
  assert.deepEqual(payload.thankyou_screens, live.thankYouScreens);
  assert.deepEqual(payload.theme, { href: 'https://api.typeform.com/themes/theme-1' });
  for (const key of ['id', '_links', 'workspace', 'created_at']) assert.equal(key in payload, false, `${key}: provider identity and metadata stay out of the body`);
  assert.deepEqual([payload.title, payload.fields[1].validations.required], ['Workshop sign-up 2027', true]);
});

test('a description goes to the welcome screen it came from, and reordering moves fields, not ids', () => {
  const compile = operation => compileTypeformEdit(resource(), { formId: 'JiLEvIgv', summary: 'Edit', operations: [operation] }).payload;
  const described = compile({ type: 'update_description', description: 'Two minutes, four questions.' });
  assert.equal(described.welcome_screens[0].properties.description, 'Two minutes, four questions.');
  assert.equal(described.welcome_screens[0].title, 'Workshop sign-up', 'the rest of the screen is untouched');
  assert.deepEqual(compile({ type: 'move_question', questionId: 'slot', position: 0 }).fields.map(field => field.id), ['f3', 'f1', 'f2']);
});

test('unsafe operations are refused by name, before anything is built', () => {
  const plan = operation => ({ formId: 'JiLEvIgv', summary: 'Edit', operations: [operation] });
  const deletePlan = plan({ type: 'delete_question', questionId: 'f2' });
  assert.throws(() => compileTypeformEdit(resource(), deletePlan), /Typeform cannot delete/i);
  for (const [form, operation, reason] of [
    [resource(), deletePlan.operations[0], /destroys|answers|delete it in Typeform/i],
    [resource(), { type: 'update_question', questionId: 'f3', changes: { type: 'dropdown' } }, /cannot change a question.s type/i],
    [withLogic(), { type: 'move_question', questionId: 'diet', position: 0 }, /logic jumps/i],
    [resource(), { type: 'update_question', questionId: 'gone', changes: { title: 'Nope' } }, /no longer exists/i],
  ]) assert.match(refuseUnsafeTypeformOperation(form, plan(operation)), reason, operation.type);
});

test('verification separates a lost field from a value that did not change', async () => {
  const before = resource();
  const plan = { formId: 'JiLEvIgv', summary: 'Rename the form', operations: [{ type: 'update_title', title: 'Workshop sign-up 2027' }] };
  const { validateFormEditPlan } = await import('../src/modules/forms/edit-validation.ts');
  const validation = validateFormEditPlan(typeformEditSnapshot(before), { summary: plan.summary, operations: plan.operations });
  assert.equal(validation.ok, true);

  const good = { ...before, title: 'Workshop sign-up 2027', updatedAt: '2026-01-03T00:00:00Z' };
  assert.deepEqual(verifyTypeformEdit(before, good, validation.expected), { ok: true });

  const lost = { ...good, fields: before.fields.slice(0, 2) };
  assert.equal(verifyTypeformEdit(before, lost, validation.expected).reason, 'missing_fields');

  const unchanged = { ...before, updatedAt: '2026-01-03T00:00:00Z' };
  assert.equal(verifyTypeformEdit(before, unchanged, validation.expected).reason, 'value_mismatch');
});

test('the snapshot comparison notices a change made elsewhere', () => {
  const base = typeformEditSnapshot(resource());
  assert.equal(typeformUnchanged(base, typeformEditSnapshot(resource())), true);
  assert.equal(typeformUnchanged(base, typeformEditSnapshot({ ...resource(), title: 'Workshop sign-up (edited in Typeform)' })), false, 'title changed');
  assert.equal(typeformUnchanged(base, typeformEditSnapshot({ ...resource(), updatedAt: '2026-01-02T00:00:05Z' })), false, 'touched');
});

const connection = userId => ({
  ok: true, provider: 'typeform', userId, externalAccountId: 'acct-1', externalAccountEmail: 'owner@example.test',
  scopes: ['forms:read', 'forms:write'], accessToken: 'token', accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
});

/** A Typeform provider over a client that applies a PUT the way Typeform does: what arrives replaces what was there. */
function harness(options = {}) {
  const calls = [];
  const live = options.live ?? resource();
  const client = {
    async getForm() { return structuredClone(live); },
    async updateForm(_token, _id, payload) {
      calls.push(payload);
      const next = {
        ...live, title: payload.title ?? live.title, fields: payload.fields ?? live.fields, settings: payload.settings ?? live.settings,
        logic: payload.logic ?? [], welcomeScreens: payload.welcomeScreens ?? [], thankYouScreens: payload.thankYouScreens ?? [],
        updatedAt: '2026-01-03T00:00:00Z',
      };
      return structuredClone(options.after ? options.after(next) : next);
    },
  };
  const provider = createTypeformProvider({ getConnection: async (userId, id) => (options.connection ? options.connection(userId, id) : connection(userId)), client });
  const apply = (operations = [{ type: 'update_title', title: 'Workshop sign-up 2027' }], expectedAccountId = 'acct-1') => provider.applyEditPlan('user-a', {
    base: typeformEditSnapshot(resource()), plan: { formId: 'JiLEvIgv', summary: 'Edit', operations }, expectedAccountId,
  });
  return { provider, calls, apply };
}

test('applyEditPlan writes the whole form once and reports the verified result', async () => {
  const { calls, apply } = harness();
  const result = await apply([{ type: 'update_question', questionId: 'diet', changes: { required: true } }]);
  assert.equal(calls.length, 1, 'one PUT, never a retry');
  assert.deepEqual(calls[0].settings, resource().settings, 'settings are echoed');
  assert.deepEqual(calls[0].logic, []);
  assert.equal(calls[0].welcomeScreens[0].properties.description, 'Sign up for the workshop.');
  assert.deepEqual(calls[0].thankYouScreens, resource().thankYouScreens, 'screens are echoed');
  assert.equal(calls[0].theme.href.endsWith('/themes/theme-1'), true);
  assert.equal(result.current.items[1].required, true);
  assert.equal(result.externalAccountId, 'acct-1');
});

test('a moved form, another account or an unusable connection is refused before any write; a lost question after the write is blocked, not retried', async () => {
  const movedLive = { ...resource(), title: 'Edited elsewhere' };
  const cases = [
    ['form moved under the proposal', { live: movedLive }, [], { code: 'edit_stale', outcome: 'stale' }, 0],
    ['a different connected account', {}, [undefined, 'someone-else'], { code: 'form_not_editable' }, 0],
    ['connection cannot be used: unapplied, never unknown', { connection: (_userId, id) => ({ ok: false, provider: id, reason: 'not_connected' }) }, [], { code: 'provider_not_connected', outcome: 'not_applied' }, 0],
    ['comes back missing a question: the write happened once, the recovery is a read', { after: next => ({ ...next, fields: next.fields.slice(0, 2) }) }, [], { code: 'provider_error', outcome: 'partial', message: /does not match the proposal/ }, 1],
  ];
  for (const [name, options, args, expected, writes] of cases) {
    const { calls, apply } = harness(options);
    const error = await apply(...args).then(() => assert.fail(`${name}: expected a refusal`), caught => caught);
    for (const [key, value] of Object.entries(expected)) {
      if (value instanceof RegExp) assert.match(error.info[key], value, `${name}: ${key}`);
      else assert.equal(error.info[key], value, `${name}: ${key}`);
    }
    assert.equal(calls.length, writes, `${name}: writes`);
  }
});

test('a Typeform record can be inspected, proposed and applied through the edit engine', async () => {
  const { provider, calls } = harness();
  const record = {
    id: 'record-1', userId: 'user-a', provider: 'typeform', externalAccountId: 'acct-1', providerFormId: 'JiLEvIgv',
    title: 'Workshop sign-up', status: 'created', editUrl: null, responderUrl: null, failureStage: null,
    requestId: 'req_create_1', specification: null, specificationVersion: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  };
  let metadata = null;
  const seen = [];
  const engine = createFormEditEngine({
    providers: { google: createPendingProvider('google', 'not used here'), typeform: provider, microsoft: createPendingProvider('microsoft', 'not used here') },
    forms: {
      async getForUser(userId, id) { return userId === 'user-a' && id === record.id ? { ...record } : null; },
      async updateMetadata(input) { metadata = input; return true; },
      async getByProviderFormId() { return null; },
    },
    drafts: createMemoryFormEditDraftStore(),
    interpreter: {
      async interpret(input) {
        seen.push(input);
        return { status: 'ready', summary: 'Made dietary needs required', question: null, explanation: null, operations: [{ type: 'update_question', questionId: 'diet', changes: { required: true } }] };
      },
    },
    now: () => new Date('2026-01-03T00:00:00.000Z'),
    newId: () => '11111111-1111-4111-8111-111111111111',
    log: () => {},
  });

  const target = { kind: 'record', formRecordId: 'record-1' };
  const inspected = await engine.inspect('user-a', target);
  assert.deepEqual([inspected.provider, inspected.loaded.current.providerFormId, inspected.loaded.current.items.length], ['typeform', 'JiLEvIgv', 3]);
  assert.equal(seen.length, 0, 'inspecting a form never calls the model');

  const proposed = await engine.interpret('user-a', { target, request: 'make dietary needs required' });
  assert.equal(proposed.status, 'ready');
  assert.equal(proposed.draft.provider, 'typeform', 'the draft remembers which provider it belongs to');
  assert.equal(seen[0].provider, 'typeform', 'the model is briefed with Typeform rules, not Google ones');

  const result = await engine.confirm('user-a', { draftId: proposed.draft.id, version: 1, confirm: true });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1, 'exactly one write');
  assert.equal(calls[0].fields[1].validations.required, true);
  assert.equal(metadata?.title, 'Workshop sign-up', 'the Intake record is refreshed from the verified form');
});

test('structural operations rebuild the index, so a later update edits the named question', () => {
  const plan = operations => ({ formId: 'JiLEvIgv', summary: 'Edit', operations });
  const titles = payload => payload.fields.map(field => field.title);

  // Add at the front shifts every existing field; the update must still land on diet.
  const added = compileTypeformEdit(resource(), plan([
    { type: 'add_question', position: 0, question: { title: 'Email address', type: 'short_text', required: true } },
    { type: 'update_question', questionId: 'diet', changes: { title: 'Dietary requirements' } },
    { type: 'update_question', questionId: 'slot', changes: { options: ['Morning', 'Evening'] } },
  ])).payload;
  assert.deepEqual(titles(added), ['Email address', 'Full name', 'Dietary requirements', 'Which session?']);
  assert.deepEqual(added.fields[3].properties.choices, [{ label: 'Morning' }, { label: 'Evening' }]);
  assert.equal(added.fields[2].id, 'f2', 'the renamed field is diet itself, not its neighbour');

  // Move, then update the questions the move displaced.
  const moved = compileTypeformEdit(resource(), plan([
    { type: 'move_question', questionId: 'slot', position: 0 },
    { type: 'update_question', questionId: 'name', changes: { title: 'Your full name' } },
    { type: 'update_question', questionId: 'diet', changes: { required: true } },
  ])).payload;
  assert.deepEqual(moved.fields.map(field => field.id), ['f3', 'f1', 'f2']);
  assert.deepEqual(titles(moved), ['Which session?', 'Your full name', 'Dietary needs']);
  assert.equal(moved.fields[2].validations.required, true);
  assert.equal(moved.fields[1].validations.required, true, 'name was already required and stays so');
});

test('move position is the final index, matching the validator', () => {
  const plan = operations => ({ formId: 'JiLEvIgv', summary: 'Edit', operations });
  const ids = operations => compileTypeformEdit(resource(), plan(operations)).payload.fields.map(field => field.id);
  assert.deepEqual(ids([{ type: 'move_question', questionId: 'name', position: 2 }]), ['f2', 'f3', 'f1'],
    'moving down lands at the named final position, not one short');
  assert.deepEqual(ids([{ type: 'move_question', questionId: 'name', position: 1 }]), ['f2', 'f1', 'f3']);
  assert.deepEqual(ids([{ type: 'move_question', questionId: 'slot', position: 1 }]), ['f1', 'f3', 'f2']);
  // Add then move an existing question past the new one, then update it.
  const payload = compileTypeformEdit(resource(), plan([
    { type: 'add_question', position: 0, question: { title: 'Email address', type: 'short_text', required: true } },
    { type: 'move_question', questionId: 'name', position: 3 },
    { type: 'update_question', questionId: 'name', changes: { title: 'Your full name' } },
  ])).payload;
  assert.deepEqual(payload.fields.map(field => field.title),
    ['Email address', 'Dietary needs', 'Which session?', 'Your full name']);
});

test('verification compares against validator state, so a wrong-order or wrong-question result fails', async () => {
  const { validateFormEditPlan } = await import('../src/modules/forms/edit-validation.ts');
  const before = resource();
  const plan = { formId: 'JiLEvIgv', summary: 'Edit', operations: [
    { type: 'move_question', questionId: 'name', position: 2 },
    { type: 'update_question', questionId: 'diet', changes: { title: 'Dietary requirements' } },
    { type: 'update_description', description: 'Two minutes, three questions.' },
  ] };
  const validation = validateFormEditPlan(typeformEditSnapshot(before), { summary: plan.summary, operations: plan.operations });
  assert.equal(validation.ok, true);

  const { payload } = compileTypeformEdit(before, plan);
  const applied = { ...before, title: payload.title, fields: payload.fields,
    welcomeScreens: payload.welcome_screens, updatedAt: '2026-01-03T00:00:00Z' };
  assert.deepEqual(verifyTypeformEdit(before, applied, validation.expected), { ok: true },
    'the compiled payload, applied faithfully, matches the validator state');

  // The old compiler order (move lands one short) must not verify, even though it is
  // exactly what that compiler produced.
  const wrongOrder = { ...applied, fields: [applied.fields[0], applied.fields[2], applied.fields[1]] };
  assert.equal(verifyTypeformEdit(before, wrongOrder, validation.expected).ok, false, 'wrong order fails');

  const wrongQuestion = structuredClone(applied);
  wrongQuestion.fields.find(field => field.ref === 'diet').title = 'Dietary needs';
  wrongQuestion.fields.find(field => field.ref === 'slot').title = 'Dietary requirements';
  assert.equal(verifyTypeformEdit(before, wrongQuestion, validation.expected).reason, 'value_mismatch',
    'renaming the neighbour instead of the named question fails');

  const staleDescription = structuredClone(applied);
  staleDescription.welcomeScreens[0].properties.description = 'Sign up for the workshop.';
  assert.equal(verifyTypeformEdit(before, staleDescription, validation.expected).reason, 'value_mismatch',
    'a description that did not change fails');
});

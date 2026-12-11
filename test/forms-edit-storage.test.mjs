import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFormEditDraftStore } from '../src/modules/forms/edit-memory-store.ts';
import { createPostgresFormEditDraftStore } from '../src/modules/forms/edit-postgres-store.ts';

const now = new Date('2026-09-30T12:00:00Z');
const id = '00000000-0000-4000-8000-000000000001';
const formId = '1FAfakeForm0001abcdefghijklmnop';
const snapshot = {
  providerFormId: formId, revisionId: '00000001', title: 'Workshop signup', description: 'A short form.',
  editUrl: `https://docs.google.com/forms/d/${formId}/edit`, responderUrl: null, items: [], hasSections: false, hasBranching: false, isQuiz: false,
};
const verified = { ...snapshot, revisionId: '00000002', title: 'Workshop registration' };
const plan = { formId, summary: 'Rename the form', operations: [{ type: 'update_title', title: 'Workshop registration' }] };
const newDraft = { id, userId: 'user-a', provider: 'google', providerFormId: formId, formRecordId: 'form-record-1', externalAccountId: 'google-account-1', current: snapshot, plan };
const success = { ok: true, requestId: 'req_edit', providerFormId: formId, title: 'Workshop registration', editUrl: snapshot.editUrl, responderUrl: null, recordUpdated: true };

test('memory edit drafts are owner-scoped, versioned with compare-and-swap, and persist verified snapshots', async () => {
  const store = createMemoryFormEditDraftStore();
  assert.equal((await store.create(newDraft, now)).status, 'ready');
  assert.equal(await store.get('user-b', id), null);
  assert.equal(await store.revise('user-b', id, 1, plan, now), null);
  assert.equal(await store.claim('user-b', id, 1, now), null);

  assert.equal((await store.revise('user-a', id, 1, plan, now)).version, 2);
  assert.equal(await store.revise('user-a', id, 1, plan, now), null);
  assert.equal((await store.claim('user-a', id, 2, now)).status, 'applying');
  assert.equal(await store.claim('user-a', id, 2, now), null);
  assert.equal(await store.finish('user-a', id, 'applied', success, now, verified), true);
  const saved = await store.get('user-a', id);
  assert.equal(saved.status, 'applied');
  assert.deepEqual(saved.current, verified);
  assert.deepEqual(saved.result, success);
  assert.equal(await store.claim('user-a', id, saved.version, now), null);
});

test('Postgres edit-draft store uses parameterized, owner-scoped CAS updates and stores the refreshed snapshot', async () => {
  const queries = [];
  const row = {
    id, user_id: 'user-a', provider: 'google', version: 1, status: 'ready', provider_form_id: formId, form_record_id: 'form-record-1',
    external_account_id: 'google-account-1', current_form: snapshot, edit_plan: plan, result: null, created_at: now, updated_at: now,
  };
  const store = createPostgresFormEditDraftStore({ async query(sql, params) { queries.push({ sql, params }); return { rows: [row], rowCount: 1 }; } });
  await store.create(newDraft, now);
  await store.get('user-a', id);
  await store.revise('user-a', id, 1, plan, now);
  await store.claim('user-a', id, 1, now);
  await store.markStale('user-a', id, 1, { ok: false, failure: { error: 'stale', code: 'edit_stale', requestId: 'req_edit', outcome: 'stale' } }, now);
  await store.finish('user-a', id, 'applied', success, now, verified);
  await store.discard('user-a', id);

  assert.equal(queries.length, 7);
  for (const { sql, params } of queries) {
    assert.doesNotMatch(sql, /user-a|Workshop registration/);
    assert.ok(params.includes('user-a'), 'every read/write is scoped to the session user');
  }
  const expected = [
    [0, /^INSERT INTO form_edit_draft/], [1, /WHERE user_id = \$1 AND id = \$2/],
    [2, /version = version \+ 1/], [2, /version = \$3 AND status = 'ready'/],
    [3, /status = 'applying'/], [3, /version = \$3 AND status = 'ready'/],
    [4, /status = 'stale'/], [5, /current_form = COALESCE\(\$6::jsonb, current_form\)/], [6, /status = 'ready'/],
  ];
  for (const [index, pattern] of expected) assert.match(queries[index].sql, pattern, `query ${index}`);
  assert.deepEqual(JSON.parse(queries[0].params[6]), snapshot);
  assert.deepEqual(JSON.parse(queries[0].params[7]), plan);
  assert.deepEqual(JSON.parse(queries[5].params[5]), verified);
});

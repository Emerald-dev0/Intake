import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMemoryFormStore } from '../src/modules/forms/memory-store.ts';
import { createPostgresFormStore } from '../src/modules/forms/postgres-store.ts';
import { SPEC_VERSION } from '../src/modules/forms/specification.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';
import { EXAMPLE_SPECIFICATION } from '../src/shared/forms.ts';

const NOW = new Date('2026-10-01T10:00:00Z');

const sampleRecord = (overrides = {}) => ({
  id: 'lib-form-1', userId: 'user-a', provider: 'google', externalAccountId: 'google-account-of-user-a',
  providerFormId: '1FAfakeForm0001abcdefghijklmnop', title: 'Final Year Project Registration',
  description: 'Registration form for computer science students.', status: 'created',
  editUrl: 'https://docs.google.com/forms/d/1FAfakeForm0001abcdefghijklmnop/edit',
  responderUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSfake1/viewform', failureStage: null, requestId: 'req_library_1',
  specification: parseFormSpecification(EXAMPLE_SPECIFICATION).specification, specificationVersion: SPEC_VERSION,
  source: 'created', lastSyncedAt: NOW, archivedAt: null,
  ...overrides,
});

function recordingStore(rows = [], rowCount = rows.length) {
  const queries = [];
  return { queries, store: createPostgresFormStore({ async query(sql, params) { queries.push({ sql, params }); return { rows, rowCount }; } }) };
}

test('the 005_form_library migration adds the library columns and stores no secrets or responses', async () => {
  const sql = await readFile(new URL('../db/migrations/005_form_library.sql', import.meta.url), 'utf8');
  for (const pattern of [
    /ALTER TABLE form ADD COLUMN IF NOT EXISTS description text/,
    /ALTER TABLE form ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'created'/,
    /ALTER TABLE form ADD COLUMN IF NOT EXISTS last_synced_at timestamptz/,
    /ALTER TABLE form ADD COLUMN IF NOT EXISTS archived_at timestamptz/,
    /ALTER TABLE form ALTER COLUMN specification DROP NOT NULL/,
    /CREATE INDEX IF NOT EXISTS form_user_library_idx\s+ON form \(user_id, archived_at, created_at DESC\)/,
  ]) assert.match(sql, pattern);
  assert.doesNotMatch(sql, /token|password|secret|credential|response_data/i, 'no sensitive tokens or responses stored');
});

test('postgres listLibrary is scoped to the user, hides archived forms and parameterizes the limit', async () => {
  const row = {
    id: 'form-1', provider: 'google', provider_form_id: '1FAfake1', title: 'Student Survey', description: 'Annual survey',
    status: 'created', failure_stage: null, edit_url: 'https://docs.google.com/forms/d/1FAfake1/edit',
    responder_url: 'https://docs.google.com/forms/d/e/1FAfake1/viewform', source: 'created',
    last_synced_at: NOW, archived_at: null, created_at: NOW, updated_at: NOW,
  };
  const { queries, store } = recordingStore([row]);
  const active = await store.listLibrary('user-a', { archived: false, limit: 10 });
  assert.equal(queries.length, 1);
  for (const pattern of [/WHERE user_id = \$1/, /AND archived_at IS NULL/, /ORDER BY created_at DESC, id DESC/, /LIMIT \$2/]) assert.match(queries[0].sql, pattern);
  assert.deepEqual(queries[0].params, ['user-a', 10]);
  assert.deepEqual([active[0].title, active[0].source], ['Student Survey', 'created']);
});

test('postgres listLibrary searches title and description with a parameter, never inline text', async () => {
  const { queries, store } = recordingStore();
  await store.listLibrary('user-a', { query: 'Registration', sort: 'title_asc' });
  const [{ sql, params }] = queries;
  assert.match(sql, /WHERE user_id = \$1/);
  assert.match(sql, /AND \(title ILIKE \$2 OR COALESCE\(description, ''\) ILIKE \$2\)/);
  assert.match(sql, /ORDER BY LOWER\(title\) ASC, id ASC/);
  assert.equal(params[1], '%Registration%');
  assert.equal(sql.includes('Registration'), false, 'query parameter is parameterized');
});

test('postgres archive, remove and touchSync are scoped to the user and the id', async () => {
  const { queries, store } = recordingStore([], 1);
  assert.equal(await store.archive('user-a', 'form-1', true, NOW), true);
  assert.match(queries[0].sql, /UPDATE form SET archived_at = CASE WHEN \$3 = true THEN \$4 ELSE NULL END, updated_at = \$4 WHERE user_id = \$1 AND id = \$2/);
  assert.deepEqual(queries[0].params, ['user-a', 'form-1', true, NOW]);

  assert.equal(await store.remove('user-a', 'form-1'), true);
  assert.match(queries[1].sql, /DELETE FROM form WHERE user_id = \$1 AND id = \$2/);
  assert.deepEqual(queries[1].params, ['user-a', 'form-1']);

  const urls = { editUrl: 'https://docs.google.com/forms/d/abc/edit', responderUrl: 'https://docs.google.com/forms/d/e/abc/viewform' };
  assert.equal(await store.touchSync('user-a', 'form-1', { title: 'Updated Title', description: 'Updated Description', ...urls }, NOW), true);
  for (const pattern of [/UPDATE form SET title = \$3, description = \$4, edit_url = \$5/, /last_synced_at = \$7, updated_at = \$7/, /WHERE user_id = \$1 AND id = \$2/]) assert.match(queries[2].sql, pattern);
  assert.deepEqual(queries[2].params, ['user-a', 'form-1', 'Updated Title', 'Updated Description', urls.editUrl, urls.responderUrl, NOW]);
});

test('memory store keeps users apart and filters, searches and sorts the library', async () => {
  const store = createMemoryFormStore();
  const day = n => new Date(`2026-09-0${n}T10:00:00Z`);
  await store.save(sampleRecord({ id: 'form-a1', providerFormId: 'id-a1', title: 'Beta Registration', description: 'Early access signups' }), day(1));
  await store.save(sampleRecord({ id: 'form-a2', providerFormId: 'id-a2', title: 'Alpha Feedback', description: 'Product survey', source: 'imported' }), day(2));
  await store.save(sampleRecord({ id: 'form-a3', providerFormId: 'id-a3', title: 'Archived Form', description: 'Old event', archivedAt: day(3) }), day(3));
  await store.save(sampleRecord({ id: 'form-b1', userId: 'user-b', providerFormId: 'id-b1', title: 'Beta Registration', description: 'User B registration' }), day(2));

  const cases = [
    ['user-a, all', 'user-a', { archived: 'all' }, ['form-a3', 'form-a2', 'form-a1']],
    ['user-b, all', 'user-b', { archived: 'all' }, ['form-b1']],
    ['active only', 'user-a', { archived: false }, ['form-a2', 'form-a1']],
    ['archived only', 'user-a', { archived: true }, ['form-a3']],
    ['created only', 'user-a', { source: 'created', archived: 'all' }, ['form-a3', 'form-a1']],
    ['imported only', 'user-a', { source: 'imported', archived: 'all' }, ['form-a2']],
    ['search title', 'user-a', { query: 'beta', archived: 'all' }, ['form-a1']],
    ['search description', 'user-a', { query: 'survey', archived: 'all' }, ['form-a2']],
    ['title ascending', 'user-a', { sort: 'title_asc', archived: 'all' }, ['form-a2', 'form-a3', 'form-a1']],
    ['title descending', 'user-a', { sort: 'title_desc', archived: 'all' }, ['form-a1', 'form-a3', 'form-a2']],
    ['oldest first', 'user-a', { sort: 'oldest', archived: 'all' }, ['form-a1', 'form-a2', 'form-a3']],
  ];
  for (const [name, user, filter, expected] of cases) {
    assert.deepEqual((await store.listLibrary(user, filter)).map(f => f.id), expected, name);
  }
});

test('memory store refuses the same provider form id twice, even across users', async () => {
  const store = createMemoryFormStore();
  await store.save(sampleRecord({ id: 'form-1', providerFormId: 'unique-google-id' }), NOW);
  await assert.rejects(store.save(sampleRecord({ id: 'form-2', userId: 'user-b', providerFormId: 'unique-google-id' }), NOW), error => error.code === '23505');
});

test('memory store lookup, archive, unarchive and remove are scoped to the owner', async () => {
  const store = createMemoryFormStore();
  await store.save(sampleRecord({ id: 'form-1', providerFormId: 'g-12345' }), NOW);
  assert.equal((await store.getByProviderFormId('user-a', 'google', 'g-12345'))?.id, 'form-1');
  assert.equal(await store.getByProviderFormId('user-b', 'google', 'g-12345'), null, 'user scoping enforced');

  assert.equal(await store.archive('user-a', 'form-1', true, new Date(NOW.getTime() + 1000)), true);
  assert.ok((await store.getForUser('user-a', 'form-1'))?.archivedAt);
  assert.equal(await store.archive('user-a', 'form-1', false, new Date(NOW.getTime() + 2000)), true);
  assert.equal((await store.getForUser('user-a', 'form-1'))?.archivedAt, null);

  assert.equal(await store.remove('user-b', 'form-1'), false, 'cannot remove another user record');
  assert.equal(await store.remove('user-a', 'form-1'), true);
  assert.equal(await store.getForUser('user-a', 'form-1'), null);
});

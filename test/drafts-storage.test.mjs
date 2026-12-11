import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMemoryDraftStore } from '../src/modules/forms/draft-memory-store.ts';
import { createPostgresDraftStore } from '../src/modules/forms/draft-postgres-store.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';

const date = new Date('2026-09-29T09:00:00.000Z');
const spec = parseFormSpecification({ title: 'Registration', questions: [{ id: 'name', title: 'Full name', type: 'short_text', required: true }] }).specification;
const first = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', userId: 'user-a', provider: 'google', specification: spec, assumptions: [], warnings: [] };
const revision = (assumptions = []) => ({ specification: spec, assumptions, warnings: [] });
const migration = async name => (await readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8')).replace(/--.*$/gm, '');

test('the draft and edit-draft migrations are additive, owner-bound and hold no credentials', async () => {
  const editSql = await migration('004_form_edit_drafts.sql');
  for (const pattern of [
    /CREATE TABLE IF NOT EXISTS form_edit_draft \(/, /provider text NOT NULL CHECK \(provider = 'google'\)/,
    /status IN \('ready', 'applying', 'applied', 'blocked', 'stale'\)/, /form_record_id text REFERENCES form\(id\) ON DELETE SET NULL/,
    /current_form jsonb NOT NULL/, /edit_plan jsonb NOT NULL/,
    /current_form->>'providerFormId' = provider_form_id/, /edit_plan->>'formId' = provider_form_id/,
  ]) assert.match(editSql, pattern);
  assert.doesNotMatch(editSql, /access_token|refresh_token|ciphertext|respondent|response_body/i);
  for (const statement of editSql.match(/CREATE (TABLE|INDEX)[^;]*/g) ?? []) assert.match(statement, /IF NOT EXISTS/);

  const sql = await migration('003_form_drafts.sql');
  for (const pattern of [
    /CREATE TABLE IF NOT EXISTS form_draft \(/, /user_id text NOT NULL REFERENCES "user"\(id\) ON DELETE CASCADE/,
    /status IN \('ready', 'creating', 'created', 'blocked'\)/, /specification jsonb NOT NULL/, /version integer NOT NULL DEFAULT 1/,
    /CREATE INDEX IF NOT EXISTS form_draft_user_created_idx ON form_draft \(user_id, created_at DESC\)/,
  ]) assert.match(sql, pattern);
  assert.doesNotMatch(sql, /\b(access_token|refresh_token|ciphertext|provider_connection|response_body)\b/i, 'no credentials or respondent data');
  for (const [name, text] of [['004', editSql], ['003', sql]]) assert.doesNotMatch(text, /^\s*(DROP|ALTER|TRUNCATE|DELETE|UPDATE)\b/im, `${name} has no destructive SQL statements`);
});

test('memory store isolates owners, makes revision optimistic and claims one creation across concurrent requests', async () => {
  const store = createMemoryDraftStore();
  await store.create(first, date);
  assert.equal(await store.get('user-b', first.id), null);
  assert.equal(await store.revise('user-b', first.id, 1, revision(), date), null);
  assert.equal(await store.claim('user-b', first.id, 1, date), null);
  assert.equal(await store.discard('user-b', first.id), false);
  assert.equal((await store.revise('user-a', first.id, 1, revision(['Name required']), date)).version, 2);
  assert.equal((await store.get('user-a', first.id)).assumptions[0], 'Name required');
  assert.equal(await store.revise('user-a', first.id, 1, revision(), date), null);
  const claims = await Promise.all(Array.from({ length: 12 }, () => store.claim('user-a', first.id, 2, date)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await store.revise('user-a', first.id, 2, revision(), date), null);
  assert.equal(await store.discard('user-a', first.id), false);
  const result = { ok: true, requestId: 'req_1', form: { id: 'f1' }, warnings: [] };
  assert.equal(await store.finish('user-a', first.id, 'created', result, date), true);
  assert.equal(await store.finish('user-a', first.id, 'created', result, date), false);
  assert.equal(await store.claim('user-a', first.id, 2, date), null);
  assert.equal((await store.get('user-a', first.id)).result.form.id, 'f1');
});

test('a known not-created failure releases the draft, but a blocked/ambiguous failure never can be retried', async () => {
  const store = createMemoryDraftStore();
  await store.create(first, date);
  await store.claim('user-a', first.id, 1, date);
  const safe = { ok: false, failure: { error: 'Not connected', code: 'provider_not_connected', requestId: 'req_1', outcome: 'not_created' } };
  assert.equal(await store.finish('user-a', first.id, 'ready', safe, date), true);
  assert.ok(await store.claim('user-a', first.id, 1, date));
  const uncertain = { ok: false, failure: { error: 'Unknown', code: 'provider_error', requestId: 'req_2', outcome: 'unknown' } };
  assert.equal(await store.finish('user-a', first.id, 'blocked', uncertain, date), true);
  assert.equal(await store.claim('user-a', first.id, 1, date), null);
});

test('Postgres operations use parameterized user-scoped atomic compare-and-swap updates', async () => {
  const queries = [];
  const row = { id: first.id, user_id: 'user-a', provider: 'google', version: 1, status: 'ready', specification: spec, assumptions: [], warnings: [], result: null, created_at: date, updated_at: date };
  const store = createPostgresDraftStore({ async query(sql, params) { queries.push({ sql, params }); return { rows: [row], rowCount: 1 }; } });
  await store.create(first, date);
  await store.get('user-a', first.id);
  await store.revise('user-a', first.id, 1, revision(['x']), date);
  await store.claim('user-a', first.id, 1, date);
  await store.finish('user-a', first.id, 'blocked', { ok: false, failure: { error: 'unknown', code: 'internal_error', requestId: 'req_1' } }, date);
  await store.discard('user-a', first.id);
  assert.equal(queries.length, 6);
  for (const { sql, params } of queries) {
    assert.equal(sql.includes('user-a'), false);
    assert.equal(params.includes('user-a'), true);
    assert.match(sql, /(?:user_id\s*=\s*\$1|INSERT INTO form_draft \()/);
  }
  for (const { sql } of queries.slice(2, 5)) assert.match(sql, /WHERE user_id = \$1 AND id = \$2 AND .*status = 'ready'|WHERE user_id = \$1 AND id = \$2 AND status = 'creating'/);
  assert.match(queries[2].sql, /version = \$3/);
  assert.match(queries[3].sql, /version = \$3/);
  assert.match(queries[3].sql, /status = 'creating'/);
  assert.equal(JSON.parse(queries[0].params[3]).title, 'Registration');
  assert.equal(queries[0].sql.includes('Registration'), false);
  assert.equal(queries[4].params[2], 'blocked');
  assert.deepEqual((await store.get('user-a', first.id)).specification, spec);
});

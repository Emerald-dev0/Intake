import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createMemoryFormStore } from '../src/modules/forms/memory-store.ts';
import { createPostgresFormStore } from '../src/modules/forms/postgres-store.ts';
import { SPEC_VERSION } from '../src/modules/forms/specification.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';
import { EXAMPLE_SPECIFICATION } from '../src/shared/forms.ts';

const NOW = new Date('2026-09-29T09:00:00Z');
const FORM_ID = '1FAfakeForm0001abcdefghijklmnop';
const TITLE = 'Final Year Project Registration';

const record = (overrides = {}) => ({
  id: 'form-1', userId: 'user-a', provider: 'google', externalAccountId: 'google-account-of-user-a', providerFormId: FORM_ID,
  title: TITLE, status: 'created', editUrl: `https://docs.google.com/forms/d/${FORM_ID}/edit`,
  responderUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSfake1/viewform', failureStage: null, requestId: 'req_abc',
  specification: parseFormSpecification(EXAMPLE_SPECIFICATION).specification, specificationVersion: SPEC_VERSION, ...overrides,
});

function recordingPool(rows = [], rowCount = rows.length) {
  const queries = [];
  return { queries, async query(sql, params) { queries.push({ sql, params }); return { rows, rowCount }; } };
}

test('the additive form migration ties every form to its user and never stores credentials or responses', async () => {
  const files = (await readdir(new URL('../db/migrations', import.meta.url))).filter(file => file.endsWith('.sql')).sort();
  assert.deepEqual(files.slice(0, 17), ['001_provider_connections.sql', '002_forms.sql', '003_form_drafts.sql', '004_form_edit_drafts.sql', '005_form_library.sql', '006_production_hardening.sql', '007_ai_credits.sql', '007_ai_operations.sql', '008_ai_operation_compat.sql', '009_admin_indexes.sql', '010_email.sql', '011_billing.sql', '012_billing_settings.sql', '013_site_analytics.sql', '014_site_analytics_geo.sql', '015_analytics_country_precise.sql', '016_update_subscriptions.sql']);
  const raw = await readFile(new URL('../db/migrations/002_forms.sql', import.meta.url), 'utf8');
  // The header comment explains what is NOT stored, so match the statements only.
  const sql = raw.replace(/--.*$/gm, '');
  for (const pattern of [
    /CREATE TABLE IF NOT EXISTS form \(/,
    /user_id text NOT NULL REFERENCES "user"\(id\) ON DELETE CASCADE/,
    /provider text NOT NULL CHECK \(provider IN \('google', 'microsoft'\)\)/,
    /external_account_id text NOT NULL/, /provider_form_id text NOT NULL/, /title text NOT NULL/, /edit_url text/, /responder_url text/,
    /created_at timestamptz NOT NULL DEFAULT now\(\)/, /updated_at timestamptz NOT NULL DEFAULT now\(\)/,
    /UNIQUE \(provider, provider_form_id\)/, /status IN \('created', 'incomplete'\)/,
    /CREATE INDEX IF NOT EXISTS form_user_created_idx\s+ON form \(user_id, created_at DESC\)/,
    /\(status = 'created' AND failure_stage IS NULL\) OR \(status = 'incomplete' AND failure_stage IS NOT NULL AND responder_url IS NULL\)/,
  ]) assert.match(sql, pattern);
  assert.doesNotMatch(sql, /token|secret|password|cipher|credential/i, 'no credential columns');
  assert.doesNotMatch(sql, /respons|answer|respondent/i, 'no respondent data');
  assert.doesNotMatch(sql, /^\s*(DROP|ALTER|TRUNCATE|DELETE|UPDATE)\b/im, 'no statement changes or removes existing data');
  assert.equal((raw.match(/CREATE TABLE/g) ?? []).length, 1, 'one table');
  for (const statement of raw.match(/CREATE (TABLE|INDEX)[^;]*/g) ?? []) assert.match(statement, /IF NOT EXISTS/);
});

test('saving inserts one parameterized row and maps it back', async () => {
  const stored = record();
  const pool = recordingPool([{
    id: stored.id, user_id: stored.userId, provider: stored.provider, external_account_id: stored.externalAccountId,
    provider_form_id: stored.providerFormId, title: stored.title, status: stored.status, edit_url: stored.editUrl,
    responder_url: stored.responderUrl, failure_stage: null, request_id: stored.requestId, specification: stored.specification,
    specification_version: 1, created_at: NOW, updated_at: NOW,
  }]);
  const saved = await createPostgresFormStore(pool).save(stored, NOW);

  assert.equal(pool.queries.length, 1);
  const [{ sql, params }] = pool.queries;
  assert.match(sql, /^\s*INSERT INTO form \(/);
  assert.match(sql, /\$12::jsonb/);
  assert.equal(params.length, 14);
  assert.deepEqual(params.slice(0, 6), ['form-1', 'user-a', 'google', 'google-account-of-user-a', FORM_ID, TITLE]);
  assert.equal(typeof params[11], 'string', 'the specification is sent as JSON text and cast in SQL');
  assert.equal(JSON.parse(params[11]).title, TITLE);
  assert.equal(params[13], NOW);
  assert.equal(sql.includes(TITLE), false, 'values are parameters, never part of the SQL text');
  assert.deepEqual([saved.userId, saved.externalAccountId, saved.createdAt], ['user-a', 'google-account-of-user-a', NOW]);
  assert.equal(saved.specification.questions.length, EXAMPLE_SPECIFICATION.questions.length);
});

test('listing is scoped to the user with parameters, newest first, and returns summaries only', async () => {
  const row = { id: 'form-1', provider: 'google', provider_form_id: 'abc12345', title: 'T', status: 'incomplete', failure_stage: 'publish', edit_url: 'https://docs.google.com/forms/d/abc12345/edit', responder_url: null, created_at: NOW };
  const pool = recordingPool([row]);
  const list = await createPostgresFormStore(pool).listForUser("user-a'; DROP TABLE form; --", 20);
  const [{ sql, params }] = pool.queries;
  for (const pattern of [/WHERE user_id = \$1/, /ORDER BY created_at DESC, id DESC/, /LIMIT \$2/]) assert.match(sql, pattern);
  assert.deepEqual(params, ["user-a'; DROP TABLE form; --", 20]);
  assert.equal(sql.includes('DROP TABLE'), false);
  assert.deepEqual(list, [{ id: 'form-1', provider: 'google', providerFormId: 'abc12345', title: 'T', status: 'incomplete', failureStage: 'publish', editUrl: row.edit_url, responderUrl: null, createdAt: NOW }]);
  assert.equal(/specification|external_account_id|request_id|user_id,/.test(sql.split('FROM')[0]), false, 'the list does not select the specification, account or request id');
});

test('metadata refresh keeps an incomplete form responder URL null in both stores', async () => {
  const memory = createMemoryFormStore();
  await memory.save(record({ status: 'incomplete', failureStage: 'publish', responderUrl: null }), NOW);
  const { userId, id, providerFormId, externalAccountId, editUrl, responderUrl } = record();
  const input = { userId, id, providerFormId, externalAccountId, title: 'Fresh Google title', editUrl, responderUrl };
  const later = new Date(NOW.getTime() + 1);
  assert.equal(await memory.updateMetadata(input, later), true);
  const refreshed = await memory.getForUser('user-a', 'form-1');
  assert.equal(refreshed.title, 'Fresh Google title');
  assert.equal(refreshed.responderUrl, null, 'an incomplete record cannot gain a responder link during an edit metadata refresh');

  const pool = recordingPool([], 1);
  assert.equal(await createPostgresFormStore(pool).updateMetadata(input, later), true);
  const [{ sql, params }] = pool.queries;
  assert.match(sql, /responder_url = CASE WHEN status = 'created' THEN COALESCE\(\$7, responder_url\) ELSE NULL END/);
  assert.match(sql, /status IN \('created', 'incomplete'\)/);
  assert.equal(params[6], input.responderUrl, 'the candidate link stays parameterized and the row status controls storage');
});

test('the memory store mirrors the database rules: unique provider form, per-user lists, stable order', async () => {
  const store = createMemoryFormStore();
  await store.save(record({ id: 'a', providerFormId: 'form-aaaa-1111' }), NOW);
  await assert.rejects(store.save(record({ id: 'b', providerFormId: 'form-aaaa-1111', userId: 'user-b' }), NOW), error => error.code === '23505');
  await store.save(record({ id: 'c', providerFormId: 'form-cccc-2222' }), NOW);
  await store.save(record({ id: 'd', providerFormId: 'form-dddd-3333', userId: 'user-b' }), NOW);
  await store.save(record({ id: 'e', providerFormId: 'form-eeee-4444' }), new Date(NOW.getTime() + 1000));

  const forA = await store.listForUser('user-a', 10);
  assert.deepEqual(forA.map(item => item.id), ['e', 'c', 'a'], 'newest first, ties broken by id descending, like the SQL');
  assert.deepEqual((await store.listForUser('user-b', 10)).map(item => item.id), ['d']);
  assert.deepEqual(await store.listForUser('nobody', 10), []);
  assert.equal((await store.listForUser('user-a', 2)).length, 2);
  assert.equal('specification' in forA[0] || 'externalAccountId' in forA[0], false);
});

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresDevStore } from '../src/modules/dev/store.ts';
import { splitStatements } from '../db/statements.ts';

/**
 * The developer store on a real PostgreSQL, across a deployment-order gap: migration 039 (the
 * operation-key column) is run by an operator, so a running server may meet a schema without it.
 * The console must keep working and forget the key rather than throw.
 */

const migration = name => readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8');
const AT = new Date('2026-10-29T00:00:00.000Z');
const form = (id, name, slug, key) => ({
  id, projectId: 'dev_proj_before', name, slug, status: 'draft', sourceOperationKey: key, createdAt: AT, updatedAt: AT,
});

let db;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE TABLE "user" (id text PRIMARY KEY)');
  await db.exec(`INSERT INTO "user" (id) VALUES ('user_a')`);
  await db.exec(await migration('025_developer_workspace.sql'));
});

after(async () => {
  await db.close();
});

test('the store works before the operation-key column exists, forgetting the key', async () => {
  const store = createPostgresDevStore(db);
  const project = await store.createProject({
    id: 'dev_proj_before', userId: 'user_a', name: 'Checkout', slug: 'checkout', description: null, status: 'active', createdAt: AT, updatedAt: AT,
  });
  assert.equal(project.id, 'dev_proj_before');

  const created = await store.createForm(form('dev_form_before', 'Waitlist', 'waitlist', 'op_before'));
  assert.equal(created.id, 'dev_form_before');
  assert.equal(created.sourceOperationKey, null, 'the key is forgotten rather than refused');
  const forms = await store.listForms('dev_proj_before');
  assert.deepEqual(forms.map(entry => [entry.name, entry.sourceOperationKey]), [['Waitlist', null]]);
  assert.equal((await store.getForm('dev_form_before')).slug, 'waitlist');
  assert.equal((await store.getFormBySlug('dev_proj_before', 'waitlist')).id, 'dev_form_before');
});

test('once the column exists, a fresh store keeps the operation key', async () => {
  await db.exec(await migration('039_dev_form_source_operation_key.sql'));
  // The store caches what it found, so a fresh process is simulated with a new store.
  const store = createPostgresDevStore(db);
  const created = await store.createForm(form('dev_form_after', 'Beta application', 'beta-application', 'op_after'));
  assert.equal(created.sourceOperationKey, 'op_after');
  const remembered = (await store.listForms('dev_proj_before')).find(entry => entry.id === 'dev_form_after');
  assert.equal(remembered.sourceOperationKey, 'op_after');
});

test('migration 052 makes the source operation key unique, and form plus version land together', async () => {
  // Applied the way the migration runner applies a no-transaction file: statement by statement.
  for (const statement of splitStatements(await migration('052_dev_proposal_operation_key.sql'))) {
    await db.query(statement);
  }
  const store = createPostgresDevStore(db);
  const definition = {
    fields: [{ id: 'name', type: 'short_text', label: 'Your name', description: null, required: true, options: [], placeholder: null }],
    theme: { mode: 'system', primary: '#ff5a1f', background: '#ffffff', text: '#1a1b18', border: '#d8d4cc', fontFamily: null, radius: 8, transparentBackground: false },
    submitLabel: 'Submit', successMessage: null,
  };
  const version = id => ({
    id, formId: 'dev_form_proposed', version: 1, definition, state: 'draft', createdAt: AT, publishedAt: null,
  });
  const created = await store.createFormWithVersion(
    form('dev_form_proposed', 'Proposed', 'proposed', 'dev_bound_key_1'), version('dev_version_proposed'),
  );
  assert.equal(created.sourceOperationKey, 'dev_bound_key_1');
  assert.equal((await store.getFormBySourceOperationKey('dev_bound_key_1')).id, 'dev_form_proposed');
  assert.deepEqual((await store.listVersions('dev_form_proposed')).map(entry => entry.definition.fields.length), [1],
    'the questions are there with the form, not saved afterwards');

  await assert.rejects(
    store.createFormWithVersion(
      form('dev_form_duplicate', 'Duplicate', 'duplicate', 'dev_bound_key_1'),
      { ...version('dev_version_duplicate'), formId: 'dev_form_duplicate' },
    ),
    error => error.code === 'source_operation_key_conflict',
    'a concurrent retry cannot insert a second form for the same proposal',
  );
  assert.equal(await store.getForm('dev_form_duplicate'), null, 'the duplicate form was not written');
});

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresDevStore } from '../src/modules/dev/store.ts';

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

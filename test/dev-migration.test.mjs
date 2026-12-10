import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

/**
 * The developer workspace migration on a real PostgreSQL. Its constraints are rules the server
 * relies on: a project belongs to one person, a form has one address in its project, and a form has
 * at most one published version.
 */

const migration = name => readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8');
const project = (id, user, slug) => `
  INSERT INTO dev_project (id, user_id, name, slug, description, status, created_at, updated_at)
  VALUES ('${id}', '${user}', 'Checkout', '${slug}', NULL, 'active', now(), now())`;
const form = (id, slug) => `
  INSERT INTO dev_form (id, project_id, name, slug, status, created_at, updated_at)
  VALUES ('${id}', 'dev_proj_one', 'Waitlist', '${slug}', 'draft', now(), now())`;
const version = (id, number, state) => `
  INSERT INTO dev_form_version (id, form_id, version, definition, state, created_at, published_at)
  VALUES ('${id}', 'dev_form_one', ${number}, '{"fields":[]}'::jsonb, '${state}', now(), ${state === 'published' ? 'now()' : 'NULL'})`;

let db;

before(async () => {
  db = new PGlite();
  await db.exec('CREATE TABLE "user" (id text PRIMARY KEY)');
  await db.exec(await migration('025_developer_workspace.sql'));
  await db.exec(`INSERT INTO "user" (id) VALUES ('user_a'), ('user_b')`);
});

after(async () => {
  await db.close();
});

test('the migration creates exactly the three workspace tables', async () => {
  const tables = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
  assert.deepEqual(tables.rows.map(row => row.table_name).filter(name => name !== 'user'), ['dev_form', 'dev_form_version', 'dev_project']);
});

test('project addresses are unique across people and must be readable slugs', async () => {
  await db.exec(project('dev_proj_one', 'user_a', 'checkout'));
  // Not namespaced by person: two projects at /forms/checkout would make the hosted form ambiguous.
  await assert.rejects(db.exec(project('dev_proj_two', 'user_b', 'checkout')), 'the address belongs to one project');
  await assert.rejects(db.exec(project('dev_proj_bad', 'user_a', 'Not A Slug!')), 'lowercase letters, numbers and dashes only');
});

test('a form has one address in its project and at most one published version', async () => {
  await db.exec(form('dev_form_one', 'waitlist'));
  await assert.rejects(db.exec(form('dev_form_two', 'waitlist')));
  await db.exec(version('dev_ver_one', 1, 'published'));
  await assert.rejects(db.exec(version('dev_ver_two', 2, 'published')), 'a second published version is ambiguous');
  await db.exec(version('dev_ver_three', 2, 'draft'));
});

test('deleting an account takes its projects, forms and versions with it', async () => {
  await db.exec(`DELETE FROM "user" WHERE id = 'user_a'`);
  for (const query of [
    `SELECT id FROM dev_project WHERE user_id = 'user_a'`,
    `SELECT id FROM dev_form WHERE project_id = 'dev_proj_one'`,
    `SELECT id FROM dev_form_version WHERE form_id = 'dev_form_one'`,
  ]) {
    assert.equal((await db.query(query)).rows.length, 0, query);
  }
});

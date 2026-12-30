import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// Typeform edit proposals are saved in form_edit_draft like Google ones. Migration 004 only
// allowed google, so every Typeform proposal failed its insert. 051 widens the check.

const migration = name => readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8');

let db;

const insertDraft = (id, provider) => db.query(
  `INSERT INTO form_edit_draft
     (id, user_id, provider, provider_form_id, external_account_id, current_form, edit_plan)
   VALUES ($1, 'user_a', $2, 'JiLEvIgv', 'acct-1',
           '{"providerFormId":"JiLEvIgv"}'::jsonb, '{"formId":"JiLEvIgv"}'::jsonb)`,
  [id, provider],
);

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE "user" (id text PRIMARY KEY);
    CREATE TABLE form (id text PRIMARY KEY);
    INSERT INTO "user" (id) VALUES ('user_a');
  `);
  await db.exec(await migration('004_form_edit_drafts.sql'));
});

after(async () => {
  await db.close();
});

test('before 051 a Typeform edit draft cannot save; after 051 it can, and only google/typeform pass', async () => {
  await insertDraft('draft-google', 'google');
  await assert.rejects(insertDraft('draft-typeform-early', 'typeform'), /check constraint/i,
    'the original google-only check is the bug being fixed');

  await db.exec(await migration('051_form_edit_drafts_typeform.sql'));

  await insertDraft('draft-typeform', 'typeform');
  await insertDraft('draft-google-2', 'google');
  await assert.rejects(insertDraft('draft-microsoft', 'microsoft'), /check constraint/i,
    'microsoft has no edit support and stays out');
  await assert.rejects(insertDraft('draft-other', 'other'), /check constraint/i);

  const rows = await db.query(`SELECT provider FROM form_edit_draft ORDER BY id`);
  assert.deepEqual(rows.rows.map(row => row.provider), ['google', 'google', 'typeform'],
    'existing google rows survive the constraint swap');
});

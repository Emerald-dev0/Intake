import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

/**
 * The developer platform's migrations, applied in shipping order on a database that already has the
 * product tables they depend on (the credit ledger and AI operation log, with their old constraints).
 * A fresh database must end up with the tables and rules the server relies on.
 */

const migration = name => readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8');

const CHAIN = [
  '025_developer_workspace.sql',
  '026_dev_submissions.sql',
  '029_dev_insights_operation.sql',
  '031_dev_usage_daily.sql',
  '032_dev_notification_preferences.sql',
  '039_dev_form_source_operation_key.sql',
];

const preference = (id, mode, threshold) => `
  INSERT INTO dev_notification_preference (id, user_id, project_id, mode, threshold)
  VALUES ('${id}', 'user_a', 'dev_proj_usage', '${mode}', ${threshold})`;
const ledger = (id, operation) => `
  INSERT INTO credit_ledger (id, user_id, bucket, amount, entry_type, operation_type)
  VALUES ('${id}', 'user_a', 'daily', -3, 'consumption', '${operation}')`;

let db;

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE "user" (id text PRIMARY KEY);
    CREATE TABLE credit_ledger (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      bucket text NOT NULL,
      amount integer NOT NULL,
      entry_type text NOT NULL,
      operation_type text,
      period_key text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT credit_ledger_operation_type_check CHECK (
        operation_type IS NULL OR operation_type IN (
          'form_create', 'form_edit', 'form_revise',
          'subscription_grant', 'credit_purchase', 'promotion_grant'
        )
      )
    );
    CREATE TABLE ai_operation (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      operation_type text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ai_operation_operation_type_check CHECK (
        operation_type IN ('form_create', 'form_edit', 'form_revise')
      )
    );
  `);
  for (const name of CHAIN) await db.exec(await migration(name));
  await db.exec(`
    INSERT INTO "user" (id) VALUES ('user_a');
    INSERT INTO dev_project (id, user_id, name, slug, description, status, created_at, updated_at)
    VALUES ('dev_proj_usage', 'user_a', 'Checkout', 'checkout-usage', 'A project', 'active', now(), now());
  `);
});

after(async () => {
  await db.close();
});

test('the developer migrations apply in order and create the expected tables', async () => {
  const tables = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
  const names = tables.rows.map(row => row.table_name);
  for (const expected of ['dev_form', 'dev_form_version', 'dev_project', 'dev_submission', 'dev_usage_daily', 'dev_notification_preference']) {
    assert.ok(names.includes(expected), `${expected} exists after the chain runs`);
  }
});

test('a form can remember the operation that wrote it, and a hand-made form has none', async () => {
  await db.exec(`
    INSERT INTO dev_form (id, project_id, name, slug, status, source_operation_key, created_at, updated_at)
    VALUES ('dev_form_ai', 'dev_proj_usage', 'Waitlist', 'waitlist', 'draft', 'op_key_one', now(), now());
    INSERT INTO dev_form (id, project_id, name, slug, status, created_at, updated_at)
    VALUES ('dev_form_hand', 'dev_proj_usage', 'Manual', 'manual', 'draft', now(), now());
  `);
  const rows = await db.query(`SELECT id, source_operation_key FROM dev_form ORDER BY id`);
  assert.deepEqual(rows.rows.map(row => [row.id, row.source_operation_key]), [['dev_form_ai', 'op_key_one'], ['dev_form_hand', null]]);
});

test('the ledger accepts the summary operation and still refuses unknown ones', async () => {
  await db.exec(ledger('led_dev_1', 'dev_insights'));
  assert.equal((await db.query(`SELECT operation_type FROM credit_ledger WHERE id = 'led_dev_1'`)).rows[0].operation_type, 'dev_insights');
  await assert.rejects(db.exec(ledger('led_dev_2', 'not_a_real_operation')));
});

test('the usage counters refuse a negative count', async () => {
  const usage = count => `INSERT INTO dev_usage_daily (project_id, day, accepted, rejected, bytes) VALUES ('dev_proj_usage', DATE '2026-10-29', ${count}, 0, 0)`;
  await db.exec(usage(4));
  await assert.rejects(db.exec(usage(-1)));
});

test('notification preferences: valid modes only, a positive threshold, one per account and project', async () => {
  await db.exec(preference('dev_pref_1', 'off', 10));
  assert.equal((await db.query(`SELECT mode FROM dev_notification_preference WHERE id = 'dev_pref_1'`)).rows[0].mode, 'off');
  for (const [id, mode, threshold, reason] of [
    ['dev_pref_2', 'sometimes', 10, 'an unknown mode'],
    ['dev_pref_3', 'threshold', 0, 'a threshold of zero'],
    ['dev_pref_4', 'digest', 10, 'a second preference for the same account and project'],
  ]) {
    await assert.rejects(db.exec(preference(id, mode, threshold)), `${reason} is refused`);
  }
});

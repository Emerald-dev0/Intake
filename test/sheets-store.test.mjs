/**
 * The sync store against a real PostgreSQL engine. The engine relies on four guarantees here: one
 * worker holds a form at a time, an expired lease can be taken over, a superseded run cannot record
 * or finish, and recording an id twice changes nothing. Any gap would mean duplicate rows.
 */

import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresSheetsSyncStore, StaleSyncRunError, DEFAULT_LEASE_MS } from '../src/modules/forms/sheets/store.ts';

const migration = name => readFile(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8');

let db;
let store;

/** PGlite speaks SQL but not the `pg` pool interface. */
function poolFor(database) {
  const query = async (text, params) => {
    const result = await database.query(text, params);
    return { rows: result.rows, rowCount: result.rows.length };
  };
  return { query, async connect() { return { query, release() {} }; } };
}

before(async () => {
  db = new PGlite();
  // The two tables 045 points at, reduced to the columns the foreign keys need.
  await db.exec('CREATE TABLE "user" (id text PRIMARY KEY);');
  await db.exec('CREATE TABLE form (id text PRIMARY KEY, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE);');
  await db.exec(await migration('045_form_sheet_sync.sql'));
  await db.exec(await migration('047_sheet_sync_destination.sql'));
  store = createPostgresSheetsSyncStore(poolFor(db));
  await db.exec(`INSERT INTO "user" (id) VALUES ('user-a'), ('user-b');`);
});

after(async () => { await db?.close(); });

beforeEach(async () => {
  await db.exec('DELETE FROM form_sheet_row; DELETE FROM form_sheet_sync;');
  await db.exec(`INSERT INTO form (id, user_id) VALUES ('form-1', 'user-a'), ('form-2', 'user-a') ON CONFLICT (id) DO NOTHING;`);
});

const base = (overrides = {}) => ({
  formId: 'form-1',
  userId: 'user-a',
  spreadsheetId: 'SHEET_ID_1234567890abcdef',
  spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/SHEET_ID_1234567890abcdef/edit',
  sheetId: 0,
  sheetTitle: 'Responses',
  headerSignature: '[["q1","Name"]]',
  ...overrides,
});
const claim = runId => store.claimDue(runId, 10, DEFAULT_LEASE_MS);

/** A sync that `run_1` has claimed. */
async function claimed(overrides) {
  const created = await store.create(base(overrides));
  await claim('run_1');
  return created;
}

test('a new sync starts pending, enabled and due immediately', async () => {
  const created = await store.create(base());
  assert.equal(created.status, 'pending');
  assert.equal(created.enabled, true);
  assert.equal(created.cursorLastSubmitted, null);
  assert.equal(created.attempt, 0);
  const due = await claim('run_1');
  assert.deepEqual(due.map(sync => [sync.id, sync.runId]), [[created.id, 'run_1']]);
});

test('a form can only have one destination', async () => {
  await store.create(base());
  await assert.rejects(() => store.create(base({ spreadsheetId: 'SHEET_ID_other_0987654321' })));
});

test('only one worker can hold a form at a time', async () => {
  await claimed();
  assert.equal((await claim('run_2')).length, 0, 'the held lease keeps the second worker out');
});

test('a lease that expires can be taken over, and the old run is fenced off', async () => {
  const created = await claimed();
  // What a process that died mid-run leaves behind: a claimed row whose lease has run out.
  await db.query(`UPDATE form_sheet_sync SET locked_until = now() - interval '1 minute' WHERE id = $1`, [created.id]);
  const second = await claim('run_2');
  assert.equal(second.length, 1, 'the expired lease does not lock the form forever');
  assert.equal(second[0].runId, 'run_2');

  const stale = error => error instanceof StaleSyncRunError;
  await assert.rejects(() => store.recordRows(created.id, 'run_1', ['r1']), stale);
  await assert.rejects(() => store.finish(created.id, 'run_1', {
    status: 'up_to_date', cursorLastSubmitted: '2026-11-06T10:00:00.000Z', headerSignature: 'x', nextSyncAt: new Date(),
  }), stale);
  await assert.rejects(() => store.fail(created.id, 'run_1', { status: 'failed', code: 'internal_error' }), stale);
  assert.equal(await store.countRows(created.id), 0, 'the superseded run recorded nothing');
});

test('recording the same id twice changes nothing', async () => {
  const created = await claimed();
  assert.deepEqual(await store.recordRows(created.id, 'run_1', ['r1', 'r2']), ['r1', 'r2']);
  assert.deepEqual(await store.recordRows(created.id, 'run_1', ['r1', 'r2', 'r3']), ['r3'], 'only the new id is reported');
  assert.equal(await store.countRows(created.id), 3);
});

test('a finished sync stores cursor and header exactly, and is not due until its next time', async () => {
  const created = await claimed();
  await store.finish(created.id, 'run_1', {
    status: 'up_to_date',
    cursorLastSubmitted: '2026-11-06T10:04:00.000Z',
    headerSignature: '[["q1","姓名"]]',
    nextSyncAt: new Date(Date.now() + 60 * 60 * 1000),
    lastSyncedAt: new Date('2026-11-06T10:05:00.000Z'),
  });
  const read = await store.findById(created.id);
  assert.equal(read.cursorLastSubmitted.toISOString(), '2026-11-06T10:04:00.000Z');
  assert.equal(read.headerSignature, '[["q1","姓名"]]');
  assert.equal(read.status, 'up_to_date');
  assert.equal((await claim('run_2')).length, 0);
});

test('disabling stops the schedule without forgetting the destination', async () => {
  const created = await claimed();
  const disabled = await store.disable('user-a', 'form-1');
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.enabled, false);
  assert.equal((await claim('run_2')).length, 0);
  assert.equal(disabled.spreadsheetUrl, created.spreadsheetUrl);
});

test('enabling again makes the form due immediately and clears the failure', async () => {
  const created = await claimed();
  await store.fail(created.id, 'run_1', { status: 'failed', code: 'permission_revoked', retryAt: new Date(Date.now() + 86_400_000) });
  await store.disable('user-a', 'form-1');
  const enabled = await store.enable('user-a', 'form-1');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.status, 'pending');
  assert.equal(enabled.lastErrorCode, null);
  assert.equal((await claim('run_3')).length, 1);
});

test('one person cannot reach another person’s sync', async () => {
  await store.create(base());
  assert.equal(await store.findByForm('user-b', 'form-1'), null);
  assert.equal(await store.disable('user-b', 'form-1'), null);
  assert.equal(await store.enable('user-b', 'form-1'), null);
});

test('a failure records a code and a time, and waits for its retry time', async () => {
  const created = await claimed();
  const failed = await store.fail(created.id, 'run_1', { status: 'delayed', code: 'rate_limited', retryAt: new Date(Date.now() + 120_000) });
  assert.equal(failed.status, 'delayed');
  assert.equal(failed.lastErrorCode, 'rate_limited');
  assert.ok(failed.lastErrorAt instanceof Date);
  assert.equal((await claim('run_2')).length, 0, 'it waits rather than hammering Google');
});

test('deleting the form removes the sync and every id it recorded', async () => {
  const created = await claimed();
  await store.recordRows(created.id, 'run_1', ['r1', 'r2']);
  await db.exec(`DELETE FROM form WHERE id = 'form-1';`);
  assert.equal(await store.findById(created.id), null);
  const rows = await db.query('SELECT count(*)::int AS count FROM form_sheet_row;');
  assert.equal(rows.rows[0].count, 0, 'no orphaned ids are left behind');
});

test('restarting at a new destination keeps one row and forgets the cursor and recorded ids', async () => {
  const restarts = [
    [{}, { spreadsheetId: 'SHEET_ID_second_destination_0001', sheetId: 0, sheetTitle: 'Responses' }],
    [{ spreadsheetTitle: 'First', destination: 'created' }, {
      spreadsheetId: 'OTHER_SHEET_ID_0123456789ab', spreadsheetTitle: 'Somebody’s own file', destination: 'selected', sheetId: 7, sheetTitle: 'Sheet 2',
    }],
  ];
  for (const [initial, next] of restarts) {
    await db.exec('DELETE FROM form_sheet_row; DELETE FROM form_sheet_sync;');
    const first = await claimed(initial);
    await store.recordRows(first.id, 'run_1', ['r1', 'r2']);
    await store.finish(first.id, 'run_1', {
      status: 'up_to_date', cursorLastSubmitted: '2026-11-06T10:00:00.000Z', headerSignature: 'x', nextSyncAt: new Date(),
    });
    const moved = await store.restart(first.id, {
      ...next,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${next.spreadsheetId}/edit`,
      headerSignature: '[["q1","Name"]]',
    });
    assert.equal(moved.id, first.id, 'the form still has exactly one destination');
    assert.equal(moved.spreadsheetId, next.spreadsheetId);
    assert.equal(moved.destination, next.destination ?? 'created');
    assert.equal(moved.spreadsheetTitle, next.spreadsheetTitle ?? null);
    assert.equal(moved.sheetId, next.sheetId);
    assert.equal(moved.syncedCount, 0);
    assert.equal(moved.cursorLastSubmitted, null);
    assert.equal(moved.enabled, true);
    assert.equal(moved.status, 'pending');
    assert.equal(await store.countRows(first.id), 0, 'the old ledger of written ids goes with the old destination');
  }
});

test('the destination kind and title are stored and read back', async () => {
  const made = await store.create(base({ spreadsheetTitle: 'Customer feedback · Intake Responses' }));
  assert.equal(made.destination, 'created', 'the default matches the column default');
  assert.equal(made.spreadsheetTitle, 'Customer feedback · Intake Responses');

  await db.exec('DELETE FROM form_sheet_sync;');
  const chosen = await store.create(base({ destination: 'selected', spreadsheetTitle: 'Team tracker', sheetTitle: 'Sheet 2' }));
  assert.equal(chosen.spreadsheetTitle, 'Team tracker');
  assert.equal(chosen.sheetTitle, 'Sheet 2');
  assert.equal((await store.findByForm('user-a', 'form-1')).destination, 'selected');
});

test('the schema refuses an unknown destination kind and an over-long title', async () => {
  await assert.rejects(() => store.create(base({ destination: 'guessed' })), /destination/);
  await assert.rejects(() => store.create(base({ spreadsheetTitle: 'x'.repeat(201) })), /spreadsheet_title/);
});

test('retitling updates only the names it is given', async () => {
  const created = await store.create(base({ destination: 'selected', spreadsheetTitle: 'Tracker' }));
  await store.retitle(created.id, {});
  let found = await store.findById(created.id);
  assert.equal(found.sheetTitle, 'Responses');
  assert.equal(found.spreadsheetTitle, 'Tracker');

  await store.retitle(created.id, { sheetTitle: 'Answers 2026', spreadsheetTitle: 'Tracker (final)' });
  found = await store.findById(created.id);
  assert.equal(found.sheetTitle, 'Answers 2026');
  assert.equal(found.spreadsheetTitle, 'Tracker (final)');
  assert.equal(found.destination, 'selected');
  assert.equal(found.enabled, true);
});

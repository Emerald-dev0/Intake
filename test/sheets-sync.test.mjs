/**
 * The sync engine. Google gives no transaction spanning "the append landed" and "Intake recorded
 * it", so the spreadsheet itself is the record of what was written. The failure-window tests remove
 * one half of that bookkeeping and assert a second run still yields exactly one copy of each answer.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, headerFor, headerSignature, classifyFailure, retryDelayMs, MAX_ROWS_PER_RUN } from '../src/modules/forms/sheets/sync.ts';
import { GoogleSheetsApiError } from '../src/modules/forms/sheets/client.ts';
import { StaleSyncRunError } from '../src/modules/forms/sheets/store.ts';
import { createWorld, connection, formsError, networkError, question, response, sheetsError } from './helpers/sheets-harness.mjs';

const T = (minutes) => new Date(Date.UTC(2026, 10, 6, 10, minutes, 0)).toISOString();
const HEADER = headerFor([{ id: 'q1', title: 'What is your name?' }, { id: 'q2', title: 'Anything else?' }]);
const sheetOf = world => world.sheets.state.spreadsheets.get(world.sync.spreadsheetId);
const ids = world => sheetOf(world).rows.map(row => row[0]);
const saved = world => world.store.get(world.sync.id);

/** Run the sync as `runId`, taking the lease in the store first (the store record is live). */
function run(world, runId = 'run_1', patch = {}, deps = world.deps) {
  const record = Object.assign(world.store.get(world.sync.id), { runId }, patch);
  return runSync(record, runId, deps);
}

test('the first run writes the header and every historical response, in order', async () => {
  const world = createWorld({
    responses: [response('r1', T(1), { q1: ['Ada'] }), response('r2', T(2), { q1: ['Bola'], q2: ['Nothing to add'] })],
  });
  const result = await run(world);

  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 2);
  assert.equal(world.sheets.state.headerWrites, 1);
  assert.deepEqual(sheetOf(world).header, ['Response ID', 'Submitted at', 'Respondent email', 'What is your name?', 'Anything else?']);
  const rows = sheetOf(world).rows;
  assert.deepEqual(ids(world), ['r1', 'r2']);
  assert.equal(rows[0][1], T(1), 'the submission time is written as Google recorded it');
  assert.equal(rows[1][3], 'Bola');
  assert.equal(rows[1][4], 'Nothing to add');
  assert.equal(rows[0][4], '', 'a skipped question leaves an empty cell in its own column');
  assert.equal(saved(world).status, 'up_to_date');
  assert.equal(saved(world).syncedCount, 2);
  assert.equal(saved(world).cursorLastSubmitted.toISOString(), T(2));
  assert.equal(saved(world).lastErrorCode, null);
});

test('a sheet that already has the right header is not given a second one', async () => {
  const world = createWorld({ seedHeader: HEADER, responses: [response('r1', T(1), {})] });
  await run(world);
  assert.equal(world.sheets.state.headerWrites, 0);
  assert.equal(sheetOf(world).rows.length, 1);
});

test('a form with no responses finishes cleanly and writes nothing', async () => {
  const world = createWorld({ seedHeader: HEADER });
  const result = await run(world);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 0);
  assert.equal(world.sheets.state.appends, 0);
  assert.equal(saved(world).status, 'up_to_date');
  assert.equal(saved(world).cursorLastSubmitted, null, 'an empty form does not invent a cursor');
});

test('a second run writes only the responses that arrived since the first one', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  await run(world);
  world.google.state.responses.push(response('r2', T(6), {}));
  const result = await run(world, 'run_2');
  assert.equal(result.written, 1);
  assert.deepEqual(ids(world), ['r1', 'r2']);
  assert.equal(saved(world).cursorLastSubmitted.toISOString(), T(6));
});

test('a run that finds nothing new writes nothing and does not move the cursor', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  await run(world);
  const before = saved(world).cursorLastSubmitted.toISOString();
  const result = await run(world, 'run_2');
  assert.equal(result.written, 0);
  assert.equal(saved(world).cursorLastSubmitted.toISOString(), before);
  assert.equal(sheetOf(world).rows.length, 1);
});

test('responses that share a timestamp are never lost to the cursor', async () => {
  // The row cap takes only one of two same-instant answers, so the next run must start *at* it.
  const world = createWorld({ responses: [response('r1', T(1), {}), response('r2', T(1), {})], maxRowsPerRun: 1 });
  const first = await run(world);
  assert.equal(first.outcome, 'more', 'the cap hands the rest back to the scheduler');
  assert.deepEqual(ids(world), ['r1']);
  await run(world, 'run_2');
  assert.deepEqual(ids(world), ['r1', 'r2'], 'both answers, once each');
});

test('pages are followed to the end, not just the first one', async () => {
  const responses = Array.from({ length: 7 }, (_, index) => response(`r${index + 1}`, T(index + 1), { q1: [`name ${index + 1}`] }));
  const world = createWorld({ responses, pageSize: 2 });
  const result = await run(world);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 7);
  assert.deepEqual(ids(world), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
  assert.ok(world.google.state.lists >= 4, 'every page was asked for');
});

test('a long history is written in chunks and completed over several runs', async () => {
  const responses = Array.from({ length: 5 }, (_, index) => response(`r${index + 1}`, T(index + 1), {}));
  const world = createWorld({ responses, maxRowsPerRun: 2, rowsPerAppend: 1 });
  let runs = 0;
  for (;;) {
    runs += 1;
    if ((await run(world, `run_${runs}`)).outcome === 'up_to_date') break;
    assert.ok(runs < 10, 'the run makes progress instead of looping');
  }
  assert.equal(runs, 3, 'five rows, two at a time');
  assert.deepEqual(ids(world), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.equal(saved(world).syncedCount, 5);
});

test('running the same sync twice, even with the cursor reset, writes and records nothing new', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  await run(world);
  await run(world, 'run_2', { cursorLastSubmitted: null });
  assert.deepEqual(ids(world), ['r1'], 'exactly one row');
  assert.equal(saved(world).syncedCount, 1);
  assert.equal(world.store.rows.get(world.sync.id).size, 1);
});

test('a row somebody deleted from the sheet is written again rather than silently skipped', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {}), response('r2', T(2), {})] });
  await run(world);
  sheetOf(world).rows.shift();
  await run(world, 'run_2', { cursorLastSubmitted: null, syncedCount: 1 });
  assert.deepEqual(ids(world), ['r2', 'r1'], 'the sheet, not the database, decides what is missing');
  assert.ok(saved(world).syncedCount >= 1, 'the recorded count never goes backwards');
});

test('an append that lands but then throws does not produce a duplicate on the next run', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {}), response('r2', T(2), {})] });
  world.sheets.state.applyThenThrow = networkError();

  const first = await run(world);
  assert.equal(first.outcome, 'deferred', 'the run stops instead of pretending it succeeded');
  assert.equal(sheetOf(world).rows.length, 2, 'the rows are in the sheet');
  assert.equal(saved(world).status, 'delayed');
  assert.equal(saved(world).cursorLastSubmitted, null, 'the cursor did not move past unwritten work');
  assert.equal(saved(world).syncedCount, 0, 'and nothing was recorded as written');

  const second = await run(world, 'run_2');
  assert.equal(second.written, 0, 'the retry found the rows already there');
  assert.deepEqual(ids(world), ['r1', 'r2'], 'one copy of each answer');
  assert.equal(saved(world).status, 'up_to_date');
  assert.equal(saved(world).cursorLastSubmitted.toISOString(), T(2));
  assert.equal(saved(world).syncedCount, 2);
});

test('an append that never landed is retried safely', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  world.sheets.state.failAppend = sheetsError(429, { retryAfterSeconds: 5 });
  const first = await run(world);
  assert.equal(first.outcome, 'deferred');
  assert.equal(first.errorCode, 'rate_limited');
  assert.equal(sheetOf(world).rows.length, 0);
  assert.equal((await run(world, 'run_2')).written, 1);
  assert.deepEqual(ids(world), ['r1']);
});

test('rows written but never recorded locally are still not written twice', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  const original = world.deps.syncs.recordRows;
  let failures = 1;
  world.deps.syncs.recordRows = async (...args) => {
    if (failures-- > 0) throw new Error('database went away');
    return original(...args);
  };
  const first = await run(world);
  assert.equal(first.outcome, 'deferred');
  assert.equal(first.errorCode, 'internal_error');
  assert.equal(sheetOf(world).rows.length, 1, 'the row is in the sheet');

  assert.equal((await run(world, 'run_2')).written, 0);
  assert.equal(sheetOf(world).rows.length, 1, 'still exactly one row');
  assert.equal(saved(world).syncedCount, 1, 'and the count catches up to reality');
});

test('a partial append batch does not duplicate the part that landed', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {}), response('r2', T(2), {}), response('r3', T(3), {})], rowsPerAppend: 1 });
  const append = world.sheets.client.appendRows;
  let calls = 0;
  world.deps.sheets.appendRows = async (...args) => {
    if (++calls === 2) throw sheetsError(503);
    return append(...args);
  };
  assert.equal((await run(world)).outcome, 'deferred');
  assert.deepEqual(ids(world), ['r1']);
  world.deps.sheets.appendRows = append;
  await run(world, 'run_2');
  assert.deepEqual(ids(world), ['r1', 'r2', 'r3']);
});

test('a run whose lease was taken over cannot finish or record anything', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  saved(world).runId = 'run_someone_else';
  await assert.rejects(() => runSync(saved(world), 'run_1', world.deps), error => error instanceof StaleSyncRunError);
});

test('answers are stored exactly as written: formula characters as text, lists in one cell, any script', async () => {
  const world = createWorld({
    responses: [
      response('r1', T(1), { q1: ['=IMPORTXML("http://x","//a")'], q2: ['line one\nline two, with a comma'] }),
      response('r2', T(2), { q1: ['アダ', 'أدا', 'Ada 🎉'], q2: ['One', 'Two', 'Three'] }),
    ],
  });
  await run(world);
  const [first, second] = sheetOf(world).rows;
  // RAW input, so Google stores the text and runs nothing. No apostrophe is added to the answer.
  assert.equal(first[3], '=IMPORTXML("http://x","//a")');
  assert.equal(first[4], 'line one\nline two, with a comma');
  assert.equal(second[3], 'アダ, أدا, Ada 🎉');
  assert.equal(second[4], 'One, Two, Three', 'a checkbox answer is joined the same way the CSV does');
});

test('a spreadsheet that is gone stops the sync and says so, instead of retrying forever', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  world.sheets.state.deleted = true;
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'destination_unavailable');
  assert.equal(saved(world).status, 'failed');
  // Against the run's own clock: the fixtures are pinned to a date the wall clock will overtake.
  assert.ok(saved(world).nextSyncAt.getTime() > world.now().getTime(), 'it is not due again immediately');
});

test('a tab renamed in a sheet Intake created keeps working, because the id identifies it', async () => {
  const world = createWorld({ seedHeader: HEADER, responses: [response('r1', T(1), {})] });
  sheetOf(world).sheetTitle = 'Answers 2026';
  assert.equal((await run(world)).outcome, 'up_to_date');
  assert.equal(sheetOf(world).rows.length, 1);
});

test('questions that changed after rows were written stop the sync rather than mislabel them', async () => {
  const world = createWorld({ seedHeader: HEADER, seedRows: [['r0', T(1), '', 'Ada', '']] });
  world.google.state.questions = [question('q1', 'What is your name?'), question('q2', 'Anything else?'), question('q3', 'Your email?')];
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'questions_changed');
  assert.equal(sheetOf(world).rows.length, 1, 'nothing was appended into columns that mean something else');
});

test('questions that changed on an empty sheet rewrite the header and carry on', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  world.google.state.questions = [question('q1', 'Your name, please')];
  assert.equal((await run(world)).outcome, 'up_to_date');
  assert.deepEqual(sheetOf(world).header, ['Response ID', 'Submitted at', 'Respondent email', 'Your name, please']);
  assert.equal(saved(world).headerSignature, headerSignature([{ id: 'q1', title: 'Your name, please' }]));
  assert.equal(sheetOf(world).rows.length, 1);
});

test('a grant without the spreadsheet permission stops before reading anything', async () => {
  const world = createWorld({
    responses: [response('r1', T(1), {})],
    connection: connection({ scopes: ['openid', 'email', 'https://www.googleapis.com/auth/forms.body'] }),
  });
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'permission_revoked');
  assert.equal(world.google.state.lists, 0, 'no response data is read without the permission');
  assert.equal(sheetOf(world).rows.length, 0);
});

test('a connection that has to be remade stops the run', async () => {
  const world = createWorld({ connection: { ok: false, provider: 'google', reason: 'expired' } });
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'permission_revoked');
});

test('a form that is no longer yours is not synced or read', async () => {
  const world = createWorld({ deps: { getForm: async () => ({ ok: false }) } });
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'form_unavailable');
  assert.equal(world.google.state.lists, 0);
});

test('a single temporary Forms failure is retried within the run', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  world.google.state.failList = formsError(503);
  assert.equal((await run(world)).outcome, 'up_to_date');
  assert.equal(world.google.state.lists, 2, 'the read was attempted twice');
});

test('a failure that outlasts the retries delays the sync and does not advance the cursor', async () => {
  const world = createWorld({ responses: [response('r1', T(1), {})] });
  world.deps.google.listResponses = async () => { throw formsError(503); };
  const result = await run(world);
  assert.equal(result.outcome, 'deferred');
  assert.equal(result.errorCode, 'forms_unavailable');
  assert.equal(saved(world).status, 'delayed');
  assert.equal(saved(world).cursorLastSubmitted, null);
  assert.ok(saved(world).nextSyncAt.getTime() > new Date('2026-11-06T12:00:00.000Z').getTime());
});

test('failures are classified as permanent or transient', () => {
  const error = (operation, extra) => new GoogleSheetsApiError({ operation, ...extra });
  assert.deepEqual(classifyFailure(error('values.append', { kind: 'http', httpStatus: 403 })), { code: 'permission_revoked', permanent: true });
  assert.deepEqual(classifyFailure(error('spreadsheets.get', { kind: 'http', httpStatus: 404 })), { code: 'destination_unavailable', permanent: true });
  assert.equal(classifyFailure(error('values.append', { kind: 'http', httpStatus: 429 })).permanent, false);
  assert.equal(classifyFailure(error('values.append', { kind: 'timeout' })).permanent, false);
});

test('the retry delay grows and is capped', () => {
  assert.ok(retryDelayMs(1) >= 30_000);
  assert.ok(retryDelayMs(2) > retryDelayMs(1) - 5_000);
  assert.ok(retryDelayMs(20) <= 30 * 60 * 1000 + 5_000);
});

test('a form that just wrote rows is checked again sooner than an idle one', async () => {
  const busy = createWorld({ responses: [response('r1', T(1), {})] });
  const quiet = createWorld({ responses: [] });
  await run(busy);
  await run(quiet);
  assert.ok(saved(busy).nextSyncAt.getTime() < saved(quiet).nextSyncAt.getTime());
});

test('the row cap is a real bound, and the run says there is more', async () => {
  const responses = Array.from({ length: MAX_ROWS_PER_RUN + 5 }, (_, index) => response(`r${index + 1}`, T(index + 1), {}));
  const world = createWorld({ responses });
  const result = await run(world);
  assert.equal(result.outcome, 'more');
  assert.equal(result.written, MAX_ROWS_PER_RUN);
  assert.equal(saved(world).status, 'pending');
});

// An existing, human-chosen worksheet may already hold rows, be renamed, or be replaced by one
// holding somebody else's data. None of those may cause an overwrite, a duplicate or a wrong-tab write.

function existingWorld(options = {}) {
  const world = createWorld({ ...options, sync: { destination: 'selected', sheetTitle: 'Sheet 2' } });
  world.sheets.seed(world.sync.spreadsheetId, {
    title: 'Team tracker',
    sheetTitle: 'Sheet 2',
    header: options.header ?? [],
    rows: options.rows ?? [],
    extraSheets: [{ sheetId: 3, title: 'Notes', header: ['Note'], rows: [['not ours']] }],
  });
  return world;
}
const tabOf = (world, title = 'Sheet 2') => sheetOf(world).sheets.find(sheet => sheet.title === title);
const ADA_BOLA = [response('r1', T(1), { q1: ['Ada'] }), response('r2', T(2), { q1: ['Bola'] })];

test('a human-chosen worksheet is filled from the beginning and the other tab is untouched', async () => {
  const world = existingWorld({ responses: ADA_BOLA });
  const result = await run(world);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 2);
  assert.deepEqual(tabOf(world).header, HEADER);
  assert.deepEqual(tabOf(world).rows.map(row => row[0]), ['r1', 'r2']);
  assert.deepEqual(tabOf(world, 'Notes').rows, [['not ours']], 'the other tab is untouched');
});

test('a worksheet that already holds this form’s rows is continued, not restarted', async () => {
  const world = existingWorld({ header: HEADER, rows: [['r1', T(1), '', 'Ada', '']], responses: ADA_BOLA });
  const result = await run(world);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 1, 'the row already there is skipped');
  assert.deepEqual(tabOf(world).rows.map(row => row[0]), ['r1', 'r2'], 'exactly one copy of each');
  assert.equal(world.sheets.state.headerWrites, 0, 'the header it found was left alone');
});

test('a renamed worksheet keeps syncing: the tab is found by id, not by name', async () => {
  const world = existingWorld({ header: HEADER, rows: [['r1', T(1), '', 'Ada', '']], responses: ADA_BOLA });
  sheetOf(world).sheets[0].title = 'Answers 2026';
  const result = await run(world);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.written, 1);
  assert.equal(saved(world).sheetTitle, 'Answers 2026', 'the display name follows the rename');
});

test('a deleted worksheet stops the sync as a missing worksheet, not as a broken spreadsheet', async () => {
  const world = existingWorld({ responses: [response('r1', T(1), { q1: ['Ada'] })] });
  sheetOf(world).sheets = sheetOf(world).sheets.filter(sheet => sheet.title !== 'Sheet 2');
  const result = await run(world);
  assert.equal(result.outcome, 'failed');
  assert.equal(result.errorCode, 'worksheet_missing');
  assert.equal(saved(world).lastErrorCode, 'worksheet_missing');
  assert.equal(saved(world).status, 'failed');
  assert.equal(saved(world).enabled, true, 'the connection survives; only this run stopped');
});

test('a chosen worksheet holding somebody else’s data is refused, never written over', async () => {
  for (const [label, header, rows] of [
    ['a replaced header', ['Name', 'Comment'], [['Ada', 'hello']]],
    ['unrelated rows and no header', [], [['Ada', '42']]],
  ]) {
    const world = existingWorld({ header, rows, responses: [response('r1', T(1), { q1: ['Ada'] })] });
    const result = await run(world);
    assert.equal(result.outcome, 'failed', label);
    assert.equal(result.errorCode, 'worksheet_unsuitable', label);
    assert.equal(result.written, 0, label);
    assert.deepEqual(tabOf(world).header, header, `${label}: header unchanged`);
    assert.deepEqual(tabOf(world).rows, rows, `${label}: rows unchanged`);
  }
});

test('after an ambiguous append on an existing sheet, the next run still writes each answer once', async () => {
  const world = existingWorld({ header: HEADER, responses: ADA_BOLA });
  world.sheets.state.applyThenThrow = networkError();
  assert.notEqual((await run(world)).outcome, 'up_to_date', 'the run cannot claim success it did not verify');
  const second = await run(world, 'run_2', {}, { ...world.deps, now: () => new Date('2026-11-06T12:05:00.000Z') });
  assert.equal(second.outcome, 'up_to_date');
  assert.deepEqual(tabOf(world).rows.map(row => row[0]), ['r1', 'r2']);
});

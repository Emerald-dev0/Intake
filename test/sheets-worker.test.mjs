/**
 * The timer that makes syncing automatic. There is no queue or cron, so the timer is safe only
 * because its state lives in the database: work that is not due is left alone, two ticks cannot run
 * one form twice, one failure does not stop the rest, and shutdown waits for work in flight.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSheetsWorker } from '../src/modules/forms/sheets/worker.ts';
import { createWorld, makeSync, response } from './helpers/sheets-harness.mjs';

const T = minutes => new Date(Date.UTC(2026, 10, 6, 10, minutes, 0)).toISOString();

function dueRecord(overrides = {}) {
  return makeSync({
    status: 'pending', runId: null, attempt: 0, lockedUntil: null, syncedCount: 0,
    nextSyncAt: new Date('2026-11-06T11:59:00.000Z'),
    ...overrides,
  });
}

/** A world with one response whose sync record is `record` (due by default; null keeps the seeded lease). */
function dueWorld(record = {}, responses = [response('r1', T(1), {})]) {
  const world = createWorld({ responses });
  if (record) Object.assign(world.store.records.get(world.sync.id), dueRecord(record));
  world.worker = createSheetsWorker({ store: world.store, deps: world.deps });
  world.rows = () => world.sheets.state.spreadsheets.get(world.sync.spreadsheetId).rows;
  return world;
}

test('a tick syncs the forms that are due', async () => {
  const world = dueWorld({}, [response('r1', T(1), {}), response('r2', T(2), {})]);
  const result = await world.worker.runOnce();
  assert.equal(result.claimed, 1);
  assert.equal(result.written, 2);
  assert.equal(world.rows().length, 2);
  assert.equal(world.store.get(world.sync.id).status, 'up_to_date');
});

test('a form not due yet, switched off, or leased to another run is left alone', async () => {
  const cases = [
    ['not due', { status: 'up_to_date', nextSyncAt: new Date('2026-11-06T12:04:00.000Z') }],
    ['switched off', { enabled: false, status: 'disabled' }],
    ['held by a live lease', null],
  ];
  for (const [label, record] of cases) {
    const world = dueWorld(record);
    assert.equal((await world.worker.runOnce()).claimed, 0, label);
    assert.equal(world.google.state.lists, 0, `${label}: no Google call`);
    assert.equal(world.sheets.state.appends, 0, `${label}: nothing written`);
  }
});

test('two ticks at once do not run the same form twice', async () => {
  const world = dueWorld();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const list = world.deps.google.listResponses;
  world.deps.google.listResponses = async (...args) => { await gate; return list(...args); };

  const ticks = [world.worker.flush(), world.worker.flush()];
  release();
  await Promise.all(ticks);
  assert.equal(world.google.state.lists, 1, 'the second tick joined the first instead of starting another');
  assert.equal(world.rows().length, 1);
});

test('one form failing does not stop the others in the same tick', async () => {
  const world = dueWorld();
  world.store.records.set('fss_2', dueRecord({ id: 'fss_2', formId: 'form-2', spreadsheetId: 'SHEET_BROKEN_000000000000' }));
  assert.equal((await world.worker.runOnce()).claimed, 2);
  assert.equal(world.store.get(world.sync.id).status, 'up_to_date', 'the healthy form still synced');
  assert.equal(world.store.get('fss_2').status, 'failed');
});

test('a tick that throws is reported and does not take the worker down', async () => {
  const world = createWorld();
  const store = { ...world.store, claimDue: async () => { throw new Error('database is down'); } };
  const errors = [];
  await createSheetsWorker({ store, deps: world.deps, onError: label => errors.push(label) }).flush();
  assert.deepEqual(errors, ['Sheet sync tick failed']);
});

test('stopping waits for the run already in flight, and nothing runs afterwards', async () => {
  const world = dueWorld();
  let finished = false;
  const append = world.deps.sheets.appendRows;
  world.deps.sheets.appendRows = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    const result = await append(...args);
    finished = true;
    return result;
  };
  world.worker.start();
  await world.worker.stop();
  assert.equal(finished, true, 'a half-written run is not abandoned on shutdown');
  assert.equal(world.store.get(world.sync.id).status, 'up_to_date');

  const stopped = dueWorld();
  await stopped.worker.stop();
  await stopped.worker.flush();
  assert.equal(stopped.google.state.lists, 0);
});

test('starting twice does not create two timers', async () => {
  const world = createWorld();
  let ticks = 0;
  const store = { ...world.store, async claimDue(...args) { ticks += 1; return world.store.claimDue(...args); } };
  const worker = createSheetsWorker({ store, deps: world.deps });
  worker.start();
  worker.start();
  await worker.stop();
  assert.equal(ticks, 1, 'one immediate tick, not two');
});

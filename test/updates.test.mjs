import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { createUpdatesRouter } from '../src/modules/updates/routes.ts';
import { createPostgresUpdatesStore } from '../src/modules/updates/store.ts';

/** Mounts the router on `store` and returns a subscribe function; the server closes with the test. */
async function mount(t, store) {
  const app = express();
  app.use('/api/updates', createUpdatesRouter({ store }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return body => fetch(`${base}/api/updates/subscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('a valid address subscribes; invalid ones are rejected', async t => {
  const subscribed = [];
  const post = await mount(t, { async subscribe(email, interest) { subscribed.push([email, interest]); return 'subscribed'; } });
  const ok = await post({ email: 'Ada@Example.com', interest: 'pro' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { status: 'subscribed' });
  assert.equal((await post({ email: 'bob@example.com' })).status, 200);
  assert.deepEqual(subscribed, [['ada@example.com', 'pro'], ['bob@example.com', 'updates']], 'addresses are lowercased; interest defaults to updates');
  for (const bad of [{ email: 'not-an-email' }, { email: '' }, {}, { email: 'a@b' }]) {
    const res = await post(bad);
    assert.equal(res.status, 400, `${JSON.stringify(bad)} is rejected`);
    assert.match((await res.json()).error, /valid email/);
  }
});

test('honeypot submissions are accepted and silently dropped', async t => {
  let calls = 0;
  const post = await mount(t, { async subscribe() { calls += 1; return 'subscribed'; } });
  const res = await post({ email: 'bot@example.com', website: 'http://spam.example' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'subscribed' });
  assert.equal(calls, 0, 'nothing reaches the store');
});

test('store failures surface as temporary unavailability, never internals', async t => {
  const post = await mount(t, { async subscribe() { throw new Error('updates_store_unavailable'); } });
  const res = await post({ email: 'ada@example.com' });
  assert.equal(res.status, 503);
  assert.ok(!(await res.json()).error.includes('updates_store_unavailable'));
});

test('the postgres store inserts idempotently and lowercases', async () => {
  const queries = [];
  const pool = { async query(sql, params = []) {
    queries.push([String(sql), params]);
    return String(sql).startsWith('SELECT 1 FROM update_subscription') ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
  } };
  assert.equal(await createPostgresUpdatesStore(pool, () => 'us_test').subscribe('Ada@Example.com', 'pro'), 'subscribed');
  assert.deepEqual(queries.find(([sql]) => sql.startsWith('INSERT INTO update_subscription'))[1], ['us_test', 'ada@example.com', 'pro']);
});

test('migration 016 owns the update subscriptions table', async () => {
  const sql = (await readFile(new URL('../db/migrations/016_update_subscriptions.sql', import.meta.url), 'utf8')).replace(/--.*$/gm, '');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS update_subscription \(/);
  assert.match(sql, /UNIQUE|unique/i);
});

/**
 * Whether this deployment can open Google's file chooser, and what the page may be told. A server
 * without a valid key must say so plainly instead of opening a dialog that fails later.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { readPickerConfig } from '../src/modules/forms/sheets/picker.ts';
import { createSheetsRouter } from '../src/modules/forms/sheets/routes.ts';
import { connection, createFakeSheets, createMemorySyncStore, FORM, FORMS_SCOPE } from './helpers/sheets-harness.mjs';

const API_KEY = `AIza${'b'.repeat(35)}`;
const APP_ID = '123456789012';
const READY = { GOOGLE_PICKER_API_KEY: API_KEY, GOOGLE_PICKER_APP_ID: APP_ID };
const PICKER_PATH = `/api/forms/${FORM.id}/sheets/picker`;

test('a valid key turns the chooser on; the project number is optional', () => {
  assert.deepEqual(
    (({ available, apiKey, appId, problem }) => ({ available, apiKey, appId, problem }))(readPickerConfig(READY)),
    { available: true, apiKey: API_KEY, appId: APP_ID, problem: null },
  );
  const noAppId = readPickerConfig({ GOOGLE_PICKER_API_KEY: API_KEY });
  assert.equal(noAppId.available, true);
  assert.equal(noAppId.appId, null);
});

test('a missing or malformed key, or a project name instead of number, turns the chooser off with the reason', () => {
  const cases = [
    [{}, /GOOGLE_PICKER_API_KEY/],
    ...['not-a-key', 'AIzaSHORT', 'sk_live_123'].map(bad => [{ GOOGLE_PICKER_API_KEY: bad, GOOGLE_PICKER_APP_ID: APP_ID }, /GOOGLE_PICKER_API_KEY/]),
    [{ GOOGLE_PICKER_API_KEY: API_KEY, GOOGLE_PICKER_APP_ID: 'my-intake-project' }, /project number/],
  ];
  for (const [env, reason] of cases) {
    const config = readPickerConfig(env);
    assert.equal(config.available, false, JSON.stringify(env));
    assert.match(config.problem ?? '', reason);
  }
  assert.equal(readPickerConfig({}).apiKey, null);
});

async function withServer(options, fn) {
  const deps = {
    getSession: async () => (options.signedIn === false ? null : { id: 'user-a', email: 'a@intake.test', name: 'Ada' }),
    getForm: async () => (options.foreignForm ? { ok: false } : { ok: true, form: FORM }),
    entitlement: async () => ({ plan: 'pro', subscriptionStatus: 'active' }),
    // A token with an hour left: the route refuses one that has already lapsed.
    getConnection: async () => options.connection
      ?? connection({ accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
    syncs: createMemorySyncStore(),
    google: { async getForm() { return { items: [] }; } },
    sheets: createFakeSheets().client,
    picker: options.picker ?? readPickerConfig(READY),
    env: { BETTER_AUTH_URL: 'http://localhost:5173' },
  };
  const app = express();
  app.use('/api/forms', createSheetsRouter(deps));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(path => fetch(`${base}${path}`, { headers: { accept: 'application/json' } }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('a signed-in owner is refused plainly, with no token, until a drive.file-only token exists', async () => {
  await withServer({}, async get => {
    const response = await get(PICKER_PATH);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    assert.equal(JSON.parse(text).code, 'picker_unavailable');
    assert.equal(text.includes('ACCESS_TOKEN'), false);
    assert.equal(text.includes('accessToken'), false);

    const status = await (await get(`/api/forms/${FORM.id}/sheets`)).json();
    assert.equal(status.canPick, false);
    assert.match(status.pickerProblem, /not available/);
  });
});

test('a server without the key answers 503 and the status call says the chooser is off', async () => {
  await withServer({ picker: readPickerConfig({}) }, async get => {
    const response = await get(PICKER_PATH);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'picker_unavailable');
    assert.match(body.error, /not available/);

    const status = await (await get(`/api/forms/${FORM.id}/sheets`)).json();
    assert.equal(status.canPick, false);
    assert.match(status.pickerProblem, /not available/);
  });
});

test('no token is handed out without the permission, for a foreign form, or signed out', async () => {
  const cases = [
    [{ connection: connection({ scopes: ['openid', 'email', FORMS_SCOPE] }) }, 403, 'sheets_scope_required'],
    [{ foreignForm: true }, 404],
    [{ signedIn: false }, 401],
  ];
  for (const [options, status, code] of cases) {
    await withServer(options, async get => {
      const response = await get(PICKER_PATH);
      assert.equal(response.status, status, JSON.stringify(options));
      const text = await response.text();
      assert.equal(text.includes('ACCESS_TOKEN'), false);
      if (code) assert.equal(JSON.parse(text).code, code);
    });
  }
});

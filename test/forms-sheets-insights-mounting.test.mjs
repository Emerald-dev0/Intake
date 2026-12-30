/**
 * Insights and Sheets live under /api/forms beside the forms router. The forms router must not
 * swallow their paths, Sheets must parse its own JSON bodies and refuse cross-site mutations, and
 * the Picker must never hand the browser the full Google access token (SEC-4, SEC-6).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createFormsRouter } from '../src/modules/forms/routes.ts';
import { createInsightsRouter } from '../src/modules/forms/insights/routes.ts';
import { createSheetsRouter } from '../src/modules/forms/sheets/routes.ts';
import { readPickerConfig } from '../src/modules/forms/sheets/picker.ts';
import { connection, createFakeSheets, createMemorySyncStore, FORM } from './helpers/sheets-harness.mjs';

const ORIGIN = 'http://localhost:5173';
const ENV = { BETTER_AUTH_URL: ORIGIN };
const RESPONSES_SCOPE = 'https://www.googleapis.com/auth/forms.responses.readonly';
const SPREADSHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const PICKER = readPickerConfig({
  GOOGLE_PICKER_API_KEY: `AIza${'b'.repeat(35)}`,
  GOOGLE_PICKER_APP_ID: '123456789012',
});

async function withApp(fn) {
  const sheets = createFakeSheets();
  sheets.seed(SPREADSHEET_ID, { title: 'Support inbox', header: [] });
  const store = createMemorySyncStore();
  const getSession = async () => ({ id: 'user-a', email: 'a@intake.test', name: 'Ada' });
  const getForm = async (_userId, id) => (id === FORM.id ? { ok: true, form: FORM } : { ok: false });
  const entitlement = async () => ({ plan: 'pro', subscriptionStatus: 'active' });
  const liveConnection = connection({
    scopes: [...connection().scopes, RESPONSES_SCOPE],
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const getConnection = async () => liveConnection;

  const app = express();
  // Worst order on purpose, and no global JSON parser: production once mounted the forms router
  // first with no parser for Sheets, so every Sheets and Insights request died in its catch-all.
  app.use('/api/forms', createFormsRouter({
    engine: {
      async listForms() { return { ok: true, forms: [] }; },
      async getForm(_userId, id) {
        return id === FORM.id ? { ok: true, form: FORM } : { ok: false, error: { code: 'not_found', message: 'Form not found.' } };
      },
    },
    getSession,
    env: ENV,
  }));
  app.use('/api/forms', createInsightsRouter({
    getSession,
    getForm,
    entitlement,
    getConnection,
    googleClient: {
      async getForm() {
        return { items: [{ kind: 'question', questionId: 'q1', title: 'What is your name?', questionType: 'short_text' }] };
      },
      async listResponses() { return { responses: [], nextPageToken: null }; },
    },
  }));
  app.use('/api/forms', createSheetsRouter({
    getSession,
    getForm,
    entitlement,
    getConnection,
    syncs: store,
    google: { async getForm() { return { items: [{ kind: 'question', questionId: 'q1', title: 'What is your name?' }] }; } },
    sheets: sheets.client,
    picker: PICKER,
    env: ENV,
  }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));

  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({
      sheets,
      store,
      get: path => fetch(`${base}${path}`),
      send: (path, { method = 'POST', body, origin = ORIGIN } = {}) => fetch(`${base}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(origin ? { origin } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('insights and sheets answer even when the forms router is mounted first', async () => {
  await withApp(async world => {
    const insights = await world.get(`/api/forms/${FORM.id}/insights`);
    assert.equal(insights.status, 200);
    assert.equal((await insights.json()).status, 'ready');

    const status = await world.get(`/api/forms/${FORM.id}/sheets`);
    assert.equal(status.status, 200);
    const body = await status.json();
    assert.equal(body.state, 'not_enabled');
    assert.equal(body.canSync, true);
    assert.equal(body.canPick, false, 'the chooser stays off until a drive.file-only token exists');
    assert.match(body.pickerProblem, /not available/);
  });
});

test('sheets inspect reads its JSON body without a global parser', async () => {
  await withApp(async world => {
    const response = await world.send(`/api/forms/${FORM.id}/sheets/inspect`, { body: { spreadsheetId: SPREADSHEET_ID } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).spreadsheetId, SPREADSHEET_ID);
  });
});

test('sheets mutations refuse cross-site and origin-less requests, and change nothing', async () => {
  await withApp(async world => {
    for (const origin of ['https://evil.example', null]) {
      const create = await world.send(`/api/forms/${FORM.id}/sheets`, { origin });
      assert.equal(create.status, 403, `origin ${origin}`);
      assert.equal((await create.json()).code, 'forbidden');
      const inspect = await world.send(`/api/forms/${FORM.id}/sheets/inspect`, { body: { spreadsheetId: SPREADSHEET_ID }, origin });
      assert.equal(inspect.status, 403, `inspect origin ${origin}`);
      const disable = await world.send(`/api/forms/${FORM.id}/sheets`, { method: 'DELETE', origin });
      assert.equal(disable.status, 403, `delete origin ${origin}`);
    }
    assert.equal(world.sheets.state.created.length, 0, 'no spreadsheet was created');
    assert.equal(world.store.records.size, 0, 'no sync was saved');

    const sameOrigin = await world.send(`/api/forms/${FORM.id}/sheets`);
    assert.equal(sameOrigin.status, 201, 'the same request from Intake itself still works');
  });
});

test('the picker endpoint never returns the Google access token', async () => {
  await withApp(async world => {
    const response = await world.get(`/api/forms/${FORM.id}/sheets/picker`);
    assert.equal(response.status, 503);
    const text = await response.text();
    assert.equal(JSON.parse(text).code, 'picker_unavailable');
    assert.equal(text.includes('ACCESS_TOKEN'), false);
    assert.equal(text.includes('accessToken'), false);
  });
});

test('unknown forms paths still answer 404 in the forms shape', async () => {
  await withApp(async world => {
    const response = await world.get('/api/forms/nope/unknown-thing');
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, 'invalid_request');
  });
});

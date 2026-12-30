/**
 * Connecting a spreadsheet somebody already has. The Picker is a convenience, not a permission:
 * every id from the browser is checked again on the server with the caller's own Google connection,
 * so a made-up id, a non-spreadsheet, a foreign file or a worksheet holding other data is refused.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createSheetsRouter } from '../src/modules/forms/sheets/routes.ts';
import { readPickerConfig } from '../src/modules/forms/sheets/picker.ts';
import { headerFor } from '../src/modules/forms/sheets/sync.ts';
import { connection, createFakeSheets, createMemorySyncStore, FORM, makeSync, sheetsError, FORMS_SCOPE } from './helpers/sheets-harness.mjs';

const PICKER = readPickerConfig({ GOOGLE_PICKER_API_KEY: `AIza${'d'.repeat(35)}`, GOOGLE_PICKER_APP_ID: '123456789012' });
const QUESTIONS = [
  { kind: 'question', questionId: 'q1', title: 'What is your name?' },
  { kind: 'question', questionId: 'q2', title: 'Anything else?' },
];
const HEADER = headerFor(QUESTIONS.map(q => ({ id: q.questionId, title: q.title })));
const INSPECT = `/api/forms/${FORM.id}/sheets/inspect`;
const CONNECT = `/api/forms/${FORM.id}/sheets/connect`;
const SPREADSHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const OLD_ID = 'OLD_SPREADSHEET_0123456789ab';
const WHOLE = { spreadsheetId: SPREADSHEET_ID };
const FIRST_TAB = { spreadsheetId: SPREADSHEET_ID, sheetId: 0 };
const NO_SHEETS_SCOPE = connection({ scopes: ['openid', 'email', FORMS_SCOPE] });

/** An accessible spreadsheet owned by the caller, with whatever worksheets a test needs. */
function ownedSpreadsheet(options = {}) {
  const sheets = createFakeSheets();
  sheets.seed(SPREADSHEET_ID, {
    title: 'Support inbox', sheetId: 0, sheetTitle: 'Responses',
    header: options.header ?? [], rows: options.rows ?? [], extraSheets: options.extraSheets ?? [],
  });
  return sheets;
}

async function withWorld(options, fn) {
  const sheets = options.sheets ?? ownedSpreadsheet();
  const store = options.store ?? createMemorySyncStore();
  const calls = { header: 0, sheets: 0 };
  const deps = {
    getSession: async () => (options.signedIn === false ? null : { id: 'user-a', email: 'a@intake.test', name: 'Ada' }),
    getForm: async (_userId, id) => (options.foreignForm || id !== FORM.id ? { ok: false } : { ok: true, form: FORM }),
    entitlement: async () => options.entitlement ?? { plan: 'pro', subscriptionStatus: 'active' },
    getConnection: async () => options.connection ?? connection({ accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }),
    syncs: store,
    google: { async getForm() { return { items: QUESTIONS }; } },
    sheets: {
      ...sheets.client,
      async getSpreadsheet(...args) {
        calls.sheets += 1;
        if (options.failMetadata) throw options.failMetadata;
        return sheets.client.getSpreadsheet(...args);
      },
      async readWorksheetSample(...args) {
        if (options.failSample) throw sheetsError(503);
        return sheets.client.readWorksheetSample(...args);
      },
      async writeHeader(...args) {
        calls.header += 1;
        if (options.failHeader) throw sheetsError(503);
        return sheets.client.writeHeader(...args);
      },
    },
    picker: PICKER,
    env: { BETTER_AUTH_URL: 'http://localhost:5173' },
  };
  const app = express();
  app.use('/api/forms', createSheetsRouter(deps));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (path, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', origin: 'http://localhost:5173' },
    body: JSON.stringify(body ?? {}),
  });
  try {
    await fn({ store, sheets, calls, send });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('inspecting a spreadsheet lists its worksheets, with no verdict yet and nothing written', async () => {
  await withWorld({ sheets: ownedSpreadsheet({ extraSheets: [{ sheetId: 7, title: 'Notes' }] }) }, async world => {
    const response = await world.send(INSPECT, WHOLE);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.title, 'Support inbox');
    assert.deepEqual(body.worksheets.map(sheet => sheet.sheetId), [0, 7], 'the numeric id is what a form stores');
    assert.deepEqual(body.worksheets.map(sheet => sheet.title), ['Responses', 'Notes']);
    assert.equal(body.worksheet, null);
    assert.equal(body.assessment, null);
    assert.deepEqual(body.header, HEADER, 'and the columns Intake would write');
    assert.equal(world.calls.header, 0);
  });
});

test('inspecting one worksheet says whether it is empty, compatible or unusable', async () => {
  const cases = [
    [{}, 'empty'],
    [{ header: HEADER, rows: [['r1', '2026-11-06T10:00:00.000Z', '', 'Ada', '']] }, 'compatible'],
    [{ header: ['Name', 'Email'], rows: [['Ada', 'ada@example.com']] }, 'unsuitable'],
  ];
  for (const [content, verdict] of cases) {
    await withWorld({ sheets: ownedSpreadsheet(content) }, async world => {
      const body = await (await world.send(INSPECT, FIRST_TAB)).json();
      assert.equal(body.worksheet.title, 'Responses');
      assert.equal(body.assessment.verdict, verdict);
      if (verdict === 'compatible') assert.equal(body.assessment.existingIds, 1);
      if (verdict === 'unsuitable') assert.match(body.assessment.reason, /content of its own/);
    });
  }
});

test('an id that is not shaped like a spreadsheet id is refused before Google is called', async () => {
  await withWorld({}, async world => {
    for (const bad of ['', 'short', '../../etc/passwd', 'has spaces in it', 'a'.repeat(200), 42, null]) {
      const response = await world.send(INSPECT, { spreadsheetId: bad });
      assert.equal(response.status, 400, `${JSON.stringify(bad)} must not reach Google`);
      assert.equal((await response.json()).code, 'invalid_spreadsheet_id');
    }
    assert.equal(world.calls.sheets, 0);
  });
});

test('Google refusing or failing to open the file maps to a clear status and code', async () => {
  const cases = [
    // Not found gives no hint that the file exists for somebody else.
    [404, 404, 'spreadsheet_not_found', body => assert.equal(/other user|someone else|permission denied/i.test(body.error), false)],
    [403, 403, 'spreadsheet_forbidden', body => assert.match(body.error, /Picker/, 'names the one action that fixes it')],
    [429, 429],
    [503, 502, 'sheets_unavailable'],
  ];
  for (const [google, status, code, check] of cases) {
    await withWorld({ failMetadata: sheetsError(google) }, async world => {
      const response = await world.send(INSPECT, WHOLE);
      assert.equal(response.status, status, `Google ${google}`);
      if (!code) return;
      const body = await response.json();
      assert.equal(body.code, code);
      check?.(body);
    });
  }
});

test('a worksheet id that is not in the spreadsheet is refused', async () => {
  await withWorld({}, async world => {
    for (const sheetId of [7, '0', 1.5]) {
      const response = await world.send(INSPECT, { spreadsheetId: SPREADSHEET_ID, sheetId });
      assert.equal(response.status, 404, `${JSON.stringify(sheetId)} is not a worksheet of this file`);
      assert.equal((await response.json()).code, 'worksheet_not_found');
    }
  });
});

test('a sheet with no tabs at all is not something Intake can write to', async () => {
  const sheets = createFakeSheets();
  sheets.seed(SPREADSHEET_ID, { title: 'Odd' });
  sheets.client.getSpreadsheet = async (_token, spreadsheetId) => ({ spreadsheetId, title: 'Odd', spreadsheetUrl: null, sheets: [] });
  await withWorld({ sheets }, async world => {
    const response = await world.send(INSPECT, WHOLE);
    assert.equal(response.status, 422);
    assert.equal((await response.json()).code, 'not_a_spreadsheet');
  });
});

test('reading a worksheet fails as an upstream problem, not as a verdict', async () => {
  await withWorld({ failSample: true }, async world => {
    const response = await world.send(INSPECT, FIRST_TAB);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).code, 'sheets_unavailable');
  });
});

test('inspecting and connecting are gated like the rest of the panel, with nothing written', async () => {
  const cases = [
    [INSPECT, { signedIn: false }, 401],
    [INSPECT, { foreignForm: true }, 404],
    [INSPECT, { entitlement: { plan: 'free', subscriptionStatus: 'none' } }, 403],
    [INSPECT, { connection: NO_SHEETS_SCOPE }, 403, 'sheets_scope_required'],
    [CONNECT, { signedIn: false }, 401],
    [CONNECT, { connection: NO_SHEETS_SCOPE }, 403],
  ];
  for (const [path, options, status, code] of cases) {
    await withWorld(options, async world => {
      const response = await world.send(path, path === INSPECT ? WHOLE : FIRST_TAB);
      assert.equal(response.status, status, `${path} ${JSON.stringify(options)}`);
      if (code) assert.equal((await response.json()).code, code);
      assert.equal(world.calls.header, 0);
    });
  }
  await withWorld({}, async world => {
    assert.equal((await world.send(CONNECT, { spreadsheetId: 'nope', sheetId: 0 })).status, 400);
    assert.equal(world.calls.header, 0);
  });
});

test('an empty worksheet gets Intake’s header and starts syncing from the beginning', async () => {
  await withWorld({}, async world => {
    const response = await world.send(CONNECT, FIRST_TAB);
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.state, 'initial');
    assert.equal(body.sync.destination, 'selected');
    assert.equal(body.sync.spreadsheetTitle, 'Support inbox');
    assert.equal(body.sync.sheetId, 0);
    assert.equal(body.sync.sheetTitle, 'Responses');
    assert.equal(body.sync.spreadsheetUrl, `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`);
    assert.equal(world.calls.header, 1);
    assert.deepEqual(world.sheets.state.spreadsheets.get(SPREADSHEET_ID).header, HEADER);
    assert.equal(body.sync.cursorLastSubmitted, undefined, 'the cursor is a server detail, not a UI one');
  });
});

test('a worksheet that already holds this form’s table is used as it is, header untouched', async () => {
  const rows = [['r1', '2026-11-06T09:00:00.000Z', '', 'Ada', ''], ['r2', '2026-11-06T09:30:00.000Z', '', 'Bola', 'Yes']];
  await withWorld({ sheets: ownedSpreadsheet({ header: [...HEADER], rows }) }, async world => {
    const response = await world.send(CONNECT, FIRST_TAB);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).sync.destination, 'selected');
    assert.equal(world.calls.header, 0, 'no header is written over an existing one');
  });
});

test('a worksheet holding other data, or content beside the table, is refused and nothing is written', async () => {
  const cases = [
    [{ header: ['Name', 'Score'], rows: [['Ada', 42]] }, /content of its own/],
    // Appending would shift a note typed beside the table.
    [{ header: [...HEADER], rows: [['r1', '2026-11-06T09:00:00.000Z', '', 'Ada', '', '', 'a note somebody typed']] }, /columns beside it/],
  ];
  for (const [content, reason] of cases) {
    await withWorld({ sheets: ownedSpreadsheet(content) }, async world => {
      const response = await world.send(CONNECT, FIRST_TAB);
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.equal(body.code, 'worksheet_unsuitable');
      assert.match(body.error, reason);
      assert.equal(world.calls.header, 0);
      assert.equal(world.store.records.size, 0, 'and no sync is recorded');
    });
  }
});

test('the destination is inspected again when connecting, not trusted from the earlier look', async () => {
  await withWorld({ sheets: ownedSpreadsheet({ header: ['Name'], rows: [['Ada']] }) }, async world => {
    assert.equal((await (await world.send(INSPECT, FIRST_TAB)).json()).assessment.verdict, 'unsuitable');
    assert.equal((await world.send(CONNECT, FIRST_TAB)).status, 409, 'the connect request refuses on its own evidence');
    assert.equal(world.calls.header, 0);
  });
});

test('a form can only have one destination, and a second connect says it is already on', async () => {
  await withWorld({}, async world => {
    assert.equal((await world.send(CONNECT, FIRST_TAB)).status, 201);
    const again = await world.send(CONNECT, FIRST_TAB);
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, 'already_enabled');
    assert.equal(world.store.records.size, 1);
  });
});

test('switching a live sync to another spreadsheet needs an explicit confirmation', async () => {
  const store = createMemorySyncStore([makeSync({ spreadsheetId: OLD_ID, sheetTitle: 'Responses' })]);
  await withWorld({ store }, async world => {
    const unconfirmed = await world.send(CONNECT, FIRST_TAB);
    assert.equal(unconfirmed.status, 409);
    assert.equal((await unconfirmed.json()).code, 'destination_change_unconfirmed');
    assert.equal(world.calls.header, 0, 'nothing is initialised until the answer is yes');
    const confirmed = await world.send(CONNECT, { ...FIRST_TAB, replace: true });
    assert.equal(confirmed.status, 201);
    const body = await confirmed.json();
    assert.equal(body.sync.spreadsheetId, SPREADSHEET_ID);
    assert.equal(body.sync.destination, 'selected');
    assert.equal(world.store.records.size, 1, 'the form still has exactly one destination');
  });
});

test('the previous spreadsheet is never touched when the destination changes', async () => {
  const store = createMemorySyncStore([makeSync({ spreadsheetId: OLD_ID })]);
  const sheets = ownedSpreadsheet();
  sheets.seed(OLD_ID, { title: 'Old', header: [...HEADER], rows: [['r1', 'x', '', 'Ada', '']] });
  await withWorld({ store, sheets }, async world => {
    const before = structuredClone(sheets.state.spreadsheets.get(OLD_ID));
    assert.equal((await world.send(CONNECT, { ...FIRST_TAB, replace: true })).status, 201);
    assert.deepEqual(sheets.state.spreadsheets.get(OLD_ID), before, 'not a cell changed');
    assert.equal(sheets.state.spreadsheets.get(SPREADSHEET_ID).header.length, HEADER.length);
  });
});

test('a paused sync can be pointed at another spreadsheet without confirmation', async () => {
  const store = createMemorySyncStore([makeSync({ enabled: false, status: 'disabled' })]);
  await withWorld({ store }, async world => {
    const response = await world.send(CONNECT, FIRST_TAB);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).sync.enabled, true);
  });
});

test('a header that cannot be written leaves no half-connected sync behind', async () => {
  await withWorld({ failHeader: true }, async world => {
    assert.ok((await world.send(CONNECT, FIRST_TAB)).status >= 500);
    assert.equal(world.store.records.size, 0);
  });
});

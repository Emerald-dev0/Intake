/**
 * The Sheets client against a stubbed network. What matters most: text reaching Google is never
 * interpreted (RAW, exact), and this layer never sends a write twice.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleSheetsClient, GoogleSheetsApiError, isSpreadsheetId, columnLetter } from '../src/modules/forms/sheets/client.ts';

const ID = 'SHEET_ID_1234567890abcdef';
const TOKEN = 'ACCESS_TOKEN';

function stub(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: new URL(url), init, body: init.body ? JSON.parse(String(init.body)) : null });
    return handler();
  };
  return { calls, client: createGoogleSheetsClient({ fetchImpl }) };
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const failing = error => createGoogleSheetsClient({ fetchImpl: async () => { throw error; } });
const append = client => client.appendRows(TOKEN, ID, 'Responses', [['r1']]);

test('creating a spreadsheet asks for a title and the first tab in one request, token in the header only', async () => {
  const { calls, client } = stub(() => json({
    spreadsheetId: ID,
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
    sheets: [{ properties: { sheetId: 0, title: 'Responses' } }],
  }));
  const created = await client.createSpreadsheet(TOKEN, { title: 'Customer feedback · Intake Responses', sheetTitle: 'Responses' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].url.origin, 'https://sheets.googleapis.com');
  assert.equal(calls[0].url.pathname, '/v4/spreadsheets');
  assert.deepEqual(calls[0].body, {
    properties: { title: 'Customer feedback · Intake Responses' },
    sheets: [{ properties: { title: 'Responses' } }],
  });
  assert.equal(created.spreadsheetId, ID);
  assert.equal(created.sheetId, 0);
  assert.equal(created.sheetTitle, 'Responses');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].url.search, '', 'the token is never in the URL');
});

test('malformed answers are refused rather than guessed at', async () => {
  const malformed = error => error instanceof GoogleSheetsApiError && error.info.kind === 'malformed_response';
  const noTabId = stub(() => json({ spreadsheetId: ID, sheets: [{ properties: { title: 'Responses' } }] }));
  await assert.rejects(() => noTabId.client.createSpreadsheet(TOKEN, { title: 'x', sheetTitle: 'Responses' }), malformed);
  const html = stub(() => new Response('<html>gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  await assert.rejects(() => html.client.getSpreadsheet(TOKEN, ID), malformed);
});

test('an id that does not look like a spreadsheet id is never sent anywhere', async () => {
  const { calls, client } = stub(() => json({}));
  for (const bad of ['', '../../etc/passwd', 'abc', 'x'.repeat(400), 'has spaces in it']) {
    await assert.rejects(
      () => client.getSpreadsheet(TOKEN, bad),
      error => error instanceof GoogleSheetsApiError && error.info.kind === 'malformed_response',
      JSON.stringify(bad),
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(isSpreadsheetId(ID), true);
});

test('reading metadata asks only for what is needed and returns each tab', async () => {
  const { calls, client } = stub(() => json({
    spreadsheetId: ID,
    properties: { title: 'Customer feedback · Intake Responses' },
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
    sheets: [
      { properties: { sheetId: 0, title: 'Responses', gridProperties: { rowCount: 1000, columnCount: 26 } } },
      { properties: { sheetId: 7, title: 'Notes', gridProperties: { rowCount: 20, columnCount: 12 } } },
    ],
  }));
  const metadata = await client.getSpreadsheet(TOKEN, ID);
  assert.equal(calls[0].url.pathname, `/v4/spreadsheets/${ID}`);
  assert.match(calls[0].url.searchParams.get('fields'), /sheets\.properties/);
  assert.deepEqual(metadata.sheets.map(sheet => sheet.sheetId), [0, 7]);
  assert.equal(metadata.sheets[0].rowCount, 1000);
  assert.equal(metadata.sheets[0].columnCount, 26);
});

test('redirects are refused, so a bearer token cannot be forwarded elsewhere', async () => {
  const { calls, client } = stub(() => json({}));
  await client.getSpreadsheet(TOKEN, ID).catch(() => {});
  assert.equal(calls[0].init.redirect, 'error');
});

test('a spreadsheet that is gone reports 404 without echoing Google’s message', async () => {
  const { client } = stub(() => json({ error: { status: 'NOT_FOUND', message: 'Requested entity was not found.' } }, 404));
  await assert.rejects(
    () => client.getSpreadsheet(TOKEN, ID),
    error => error instanceof GoogleSheetsApiError && error.info.kind === 'http' && error.info.httpStatus === 404
      && error.info.googleStatus === 'NOT_FOUND' && !/entity was not found/.test(error.message),
  );
});

test('reading the sheet state fetches the id column and the header row in one call', async () => {
  const { calls, client } = stub(() => json({
    valueRanges: [
      { range: "'Responses'!A1:A3", values: [['Response ID'], ['r1'], ['r2']] },
      { range: "'Responses'!1:1", values: [['Response ID', 'Submitted at', 'Respondent email', 'Your name']] },
    ],
  }));
  const state = await client.readSheetState(TOKEN, ID, 'Responses');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, `/v4/spreadsheets/${ID}/values:batchGet`);
  assert.deepEqual(calls[0].url.searchParams.getAll('ranges'), ["'Responses'!A1:A", "'Responses'!1:1"]);
  assert.deepEqual(state.responseIds, ['r1', 'r2'], 'the header cell is not mistaken for an id');
  assert.deepEqual(state.header, ['Response ID', 'Submitted at', 'Respondent email', 'Your name']);
});

test('a tab name with a quote is escaped in the range, and an empty sheet reads as empty', async () => {
  const quoted = stub(() => json({ valueRanges: [{ values: [] }, { values: [] }] }));
  await quoted.client.readSheetState(TOKEN, ID, "Ada's responses");
  assert.equal(quoted.calls[0].url.searchParams.getAll('ranges')[0], "'Ada''s responses'!A1:A");

  const empty = stub(() => json({ valueRanges: [] }));
  assert.deepEqual(await empty.client.readSheetState(TOKEN, ID, 'Responses'), { header: [], responseIds: [] });
});

test('appending writes raw text, never interprets it, and never overwrites', async () => {
  const rows = [
    ['r1', '2026-11-06T10:00:00.000Z', '', '=IMPORTXML("http://x","//a")', 'line one\nline two'],
    ['r2', '2026-11-06T10:01:00.000Z', 'ada@example.com', "'quoted", 'アダ'],
  ];
  const { calls, client } = stub(() => json({ updates: { updatedRows: 2, updatedRange: "'Responses'!A2:E3" } }));
  const result = await client.appendRows(TOKEN, ID, 'Responses', rows);

  assert.equal(result.updatedRows, 2);
  assert.equal(calls[0].init.method, 'POST');
  assert.match(calls[0].url.pathname, /:append$/);
  assert.equal(calls[0].url.searchParams.get('valueInputOption'), 'RAW', 'nothing is evaluated as a formula');
  assert.equal(calls[0].url.searchParams.get('insertDataOption'), 'INSERT_ROWS', 'existing rows are not overwritten');
  assert.deepEqual(calls[0].body.values, rows, 'the text arrives exactly as it was written');
  assert.equal(calls[0].body.majorDimension, 'ROWS');
});

test('an append of nothing is not a request at all', async () => {
  const { calls, client } = stub(() => json({}));
  assert.equal((await client.appendRows(TOKEN, ID, 'Responses', [])).updatedRows, 0);
  assert.equal(calls.length, 0);
});

test('a failed append throws once: the client never retries a write, which would duplicate rows', async () => {
  const { calls, client } = stub(() => json({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429, { 'retry-after': '30' }));
  await assert.rejects(() => append(client));
  assert.equal(calls.length, 1);
});

test('a rate limit reports how long to wait', async () => {
  const { client } = stub(() => json({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429, { 'retry-after': '42' }));
  await assert.rejects(
    () => append(client),
    error => error.info.httpStatus === 429 && error.info.retryAfterSeconds === 42 && error.info.googleStatus === 'RESOURCE_EXHAUSTED',
  );
});

test('a permission failure is reported with its reason', async () => {
  const { client } = stub(() => json({ error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }, 403));
  await assert.rejects(() => append(client), error => error.info.httpStatus === 403 && error.info.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
});

test('a network failure or timeout is reported as an unknown outcome, not a rejection by Google', async () => {
  for (const [name, kind] of [['TypeError', 'network'], ['TimeoutError', 'timeout']]) {
    const client = failing(Object.assign(new Error('failed'), { name }));
    await assert.rejects(() => append(client), error => error.info.kind === kind, name);
  }
});

test('the header is written to row one of the columns it needs, as raw text', async () => {
  const { calls, client } = stub(() => json({ updatedCells: 5 }));
  const header = ['Response ID', 'Submitted at', 'Respondent email', 'Your name', 'Notes'];
  await client.writeHeader(TOKEN, ID, 'Responses', header);
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].url.pathname, `/v4/spreadsheets/${ID}/values/${encodeURIComponent("'Responses'!A1:E1")}`);
  assert.equal(calls[0].url.searchParams.get('valueInputOption'), 'RAW');
  assert.deepEqual(calls[0].body, { range: "'Responses'!A1:E1", majorDimension: 'ROWS', values: [header] });
});

test('column letters keep working past Z', () => {
  for (const [index, letter] of [[1, 'A'], [26, 'Z'], [27, 'AA'], [52, 'AZ'], [53, 'BA']]) {
    assert.equal(columnLetter(index), letter, String(index));
  }
});

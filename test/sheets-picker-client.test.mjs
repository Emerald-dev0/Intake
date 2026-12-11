/**
 * Google's file chooser in the browser, with Google's dialog faked. The contract: one spreadsheet id
 * out, a cancel, or a plain failure. Never a token in a URL, never a folder as a destination, never
 * a dialog built on an expired token.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSpreadsheetPicker, PICKER_SCRIPT_URL, SPREADSHEET_MIME } from '../src/web/lib/picker.ts';

const TOKEN = {
  apiKey: `AIza${'c'.repeat(35)}`,
  appId: '123456789012',
  accessToken: 'ya29.short-lived-access-token',
  tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const VALID_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const spreadsheet = id => ({ id, name: 'Q4 feedback', mimeType: SPREADSHEET_MIME });
const cancel = cb => cb({ action: 'cancel' });

/** A fake `window.google` that records its configuration and answers via `callback`. */
function fakeGoogle(callback) {
  const seen = { views: [], builder: [], appId: null };
  class DocsView {
    constructor(viewId) { seen.views.push({ viewId }); this.mime = null; this.folders = null; }
    setMimeTypes(types) { this.mime = types; return this; }
    setIncludeFolders(value) { this.folders = value; return this; }
    setSelectFolderEnabled(value) { this.folders = value; return this; }
  }
  class PickerBuilder {
    constructor() { this.parts = {}; seen.builder.push(this.parts); }
    addView(view) { this.parts.view = view; return this; }
    setOAuthToken(token) { this.parts.token = token; return this; }
    setDeveloperKey(key) { this.parts.developerKey = key; return this; }
    setAppId(appId) { seen.appId = appId; return this; }
    enableFeature() { return this; }
    setCallback(cb) { this.parts.callback = cb; return this; }
    build() {
      return {
        setVisible: visible => {
          seen.visible = visible;
          // Google calls back asynchronously, after the dialog is on screen.
          if (callback) queueMicrotask(() => callback(this.parts.callback));
        },
      };
    }
  }
  const google = {
    picker: {
      PickerBuilder, DocsView,
      ViewId: { SPREADSHEETS: 'spreadsheets' },
      Response: { ACTION: 'action', DOCUMENTS: 'docs' },
      Action: { PICKED: 'picked', CANCEL: 'cancel' },
      Document: { ID: 'id', NAME: 'name', MIME_TYPE: 'mimeType' },
      Feature: { SUPPORT_DRIVES: 'drives' },
    },
  };
  return { google, seen };
}

/** Dependencies for a page whose Google globals are `google`. */
function deps(google, { scriptFails = false, gapiNeverLoads = false, timeoutMs = 50 } = {}) {
  const calls = { scripts: [] };
  return {
    calls,
    deps: {
      getGoogle: () => google,
      getGapi: () => (google ? { load: (_library, done) => { if (!gapiNeverLoads) done(); } } : null),
      loadScript: async url => {
        calls.scripts.push(url);
        if (scriptFails) throw new Error('network');
      },
      timeoutMs,
    },
  };
}

test('a picked spreadsheet comes back as its id, from a dialog built with the token, key and project', async () => {
  const { google, seen } = fakeGoogle(cb => cb({ action: 'picked', docs: [spreadsheet(VALID_ID)] }));
  const outcome = await openSpreadsheetPicker(TOKEN, deps(google).deps);
  assert.deepEqual(outcome, { kind: 'picked', spreadsheetId: VALID_ID, name: 'Q4 feedback' });
  assert.equal(seen.visible, true);
  assert.equal(seen.builder[0].token, TOKEN.accessToken);
  assert.equal(seen.builder[0].developerKey, TOKEN.apiKey);
  assert.equal(seen.appId, TOKEN.appId);
});

test('only spreadsheets are offered, folders cannot be chosen, and closing is a cancel', async () => {
  const { google, seen } = fakeGoogle(cancel);
  assert.deepEqual(await openSpreadsheetPicker(TOKEN, deps(google).deps), { kind: 'cancelled' });
  assert.equal(seen.views[0].viewId, 'spreadsheets');
  assert.equal(seen.builder[0].view.mime, SPREADSHEET_MIME);
  assert.equal(seen.builder[0].view.folders, false);
});

test('a Google script that will not load, or a library that never arrives, fails instead of hanging', async () => {
  for (const options of [{ scriptFails: true }, { gapiNeverLoads: true, timeoutMs: 20 }]) {
    const outcome = await openSpreadsheetPicker(TOKEN, deps(null, options).deps);
    assert.equal(outcome.kind, 'failed', JSON.stringify(options));
    assert.equal(outcome.code, 'load_failed');
  }
});

test('a page that has never loaded Google fetches the loader once, then loads the picker through it', async () => {
  const { google } = fakeGoogle(cancel);
  const calls = { scripts: [], loaded: 0 };
  let ready = false;
  const cold = {
    getGoogle: () => (ready ? google : null),
    getGapi: () => ({ load: (library, done) => { calls.loaded += 1; assert.equal(library, 'picker'); ready = true; done(); } }),
    loadScript: async url => { calls.scripts.push(url); },
    timeoutMs: 50,
  };
  await openSpreadsheetPicker(TOKEN, cold);
  await openSpreadsheetPicker(TOKEN, cold);
  assert.deepEqual(calls.scripts, [PICKER_SCRIPT_URL], 'the script tag is added once');
  assert.equal(calls.loaded, 1);
});

test('an expired token, or a missing key or token, fails before any script or dialog', async () => {
  const cases = [
    [{ ...TOKEN, tokenExpiresAt: '2020-01-01T00:00:00.000Z' }, 'token_expired'],
    [{ ...TOKEN, apiKey: '' }, 'not_configured'],
    [{ ...TOKEN, accessToken: '' }, 'not_configured'],
  ];
  for (const [config, code] of cases) {
    const { google } = fakeGoogle(cancel);
    const { deps: d, calls } = deps(google);
    const outcome = await openSpreadsheetPicker(config, d);
    assert.equal(outcome.kind, 'failed');
    assert.equal(outcome.code, code);
    assert.deepEqual(calls.scripts, [], `${code}: no script fetch`);
  }
});

test('a folder, a malformed id, no document, or a throwing builder is a picker failure', async () => {
  const cases = [
    [{ id: VALID_ID, name: 'Folder', mimeType: 'application/vnd.google-apps.folder' }],
    [{ id: 'short', name: 'Odd', mimeType: SPREADSHEET_MIME }],
    [{ id: '../../etc/passwd', name: 'Nope', mimeType: SPREADSHEET_MIME }],
    [],
  ];
  for (const docs of cases) {
    const { google } = fakeGoogle(cb => cb({ action: 'picked', docs }));
    const outcome = await openSpreadsheetPicker(TOKEN, deps(google).deps);
    assert.equal(outcome.kind, 'failed', `${JSON.stringify(docs)} must not become a destination`);
    assert.equal(outcome.code, 'picker_failed');
  }
  const broken = { picker: { get PickerBuilder() { throw new Error('blocked'); } } };
  assert.equal((await openSpreadsheetPicker(TOKEN, deps(broken).deps)).code, 'picker_failed');
});

test('the first outcome wins, whatever Google sends afterwards', async () => {
  let answer;
  const { google } = fakeGoogle(cb => { answer = cb; });
  const promise = openSpreadsheetPicker(TOKEN, deps(google).deps);
  await new Promise(resolve => setTimeout(resolve, 5));
  // A double-click on the dialog can answer twice.
  answer({ action: 'cancel' });
  answer({ action: 'picked', docs: [spreadsheet(VALID_ID)] });
  assert.deepEqual(await promise, { kind: 'cancelled' });
});

test('no access token or key is ever put in a script URL', async () => {
  const { deps: d, calls } = deps(null, { gapiNeverLoads: true, timeoutMs: 20 });
  await openSpreadsheetPicker(TOKEN, d);
  assert.ok(calls.scripts.length > 0);
  for (const src of calls.scripts) {
    assert.equal(src.includes(TOKEN.accessToken), false);
    assert.equal(src.includes(TOKEN.apiKey), false);
    assert.equal(src.includes('refresh'), false);
  }
});

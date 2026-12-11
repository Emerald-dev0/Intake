/**
 * Choosing an existing spreadsheet in the panel. A file Intake makes and a file somebody already has
 * behave differently, so they must look different. The real component is mounted against a stubbed
 * Google Picker and a stubbed server.
 */

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/app/library', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { SheetSync } = await import('../src/web/app/components/SheetSync.tsx');

after(() => dom.window.close());
const realFetch = globalThis.fetch;

const FORM = {
  id: 'form-1', provider: 'google', providerFormId: 'google-form-1', title: 'Feedback',
  status: 'created', failureStage: null, editUrl: null, responderUrl: null,
  createdAt: '2026-09-01T10:00:00.000Z', description: null, source: 'created',
  lastSyncedAt: null, archivedAt: null, updatedAt: '2026-09-01T10:00:00.000Z',
};
const SPREADSHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456';
const CONNECT_BUTTON = /Connect an existing spreadsheet/;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const state = (name, overrides = {}, extra = {}) => ({
  state: name,
  canSync: true,
  canPick: extra.canPick ?? true,
  pickerProblem: extra.pickerProblem ?? null,
  sync: overrides === null ? null : {
    spreadsheetId: 'SHEET_ID_1234567890abcdef',
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/SHEET_ID_1234567890abcdef/edit',
    spreadsheetTitle: 'Feedback · Intake Responses', destination: 'created', sheetId: 0, sheetTitle: 'Responses',
    enabled: true, syncedCount: 12, lastSyncedAt: '2026-11-06T11:55:00.000Z', lastErrorCode: null,
    nextSyncAt: '2026-11-06T12:00:00.000Z',
    ...overrides,
  },
});

/** A stand-in for `window.google.picker` that answers with `control.picked` or a cancel. */
function installFakeGoogle() {
  const control = { picked: null, cancel: false };
  class DocsView {
    setMimeTypes() { return this; }
    setIncludeFolders() { return this; }
    setSelectFolderEnabled() { return this; }
  }
  class PickerBuilder {
    setOAuthToken() { return this; }
    setDeveloperKey() { return this; }
    setAppId() { return this; }
    enableFeature() { return this; }
    addView() { return this; }
    setCallback(callback) { this.callback = callback; return this; }
    build() {
      return {
        setVisible: () => queueMicrotask(() => {
          if (control.cancel) this.callback({ action: 'cancel' });
          else if (control.picked) this.callback({ action: 'picked', docs: [{ id: control.picked, name: 'Team tracker', mimeType: 'application/vnd.google-apps.spreadsheet' }] });
        }),
      };
    }
  }
  window.google = {
    picker: {
      PickerBuilder, DocsView,
      ViewId: { SPREADSHEETS: 'spreadsheets' },
      Response: { ACTION: 'action', DOCUMENTS: 'docs' },
      Action: { PICKED: 'picked', CANCEL: 'cancel' },
      Document: { ID: 'id', NAME: 'name', MIME_TYPE: 'mimeType' },
      Feature: { SUPPORT_DRIVES: 'drives' },
    },
  };
  return control;
}

const WORKSHEETS = [
  { sheetId: 0, title: 'Responses', rowCount: 1000, columnCount: 26 },
  { sheetId: 7, title: 'Notes', rowCount: 200, columnCount: 5 },
];
const inspection = (overrides = {}) => ({
  spreadsheetId: SPREADSHEET_ID,
  title: 'Team tracker',
  spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
  worksheets: WORKSHEETS,
  worksheet: null,
  assessment: null,
  header: ['Response ID', 'Submitted at', 'Respondent email', 'What is your name?', 'Anything else?'],
  ...overrides,
});
const VERDICTS = {
  empty: { verdict: 'empty', reason: null, existingRows: 0, existingIds: 0 },
  compatible: { verdict: 'compatible', reason: null, existingRows: 3, existingIds: 3 },
  unsuitable: { verdict: 'unsuitable', reason: 'This worksheet already has content of its own in its first rows.', existingRows: 4, existingIds: 0 },
};
/** Inspect answers listing the worksheets first, then the given verdict for worksheet `index`. */
const verdictFor = (verdict, index = 0) => body => json(inspection(body.sheetId === undefined ? {} : { worksheet: WORKSHEETS[index], assessment: VERDICTS[verdict] }));

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
}

async function mount(t, options = {}) {
  const control = installFakeGoogle();
  control.picked = SPREADSHEET_ID;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const target = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : null;
    requests.push({ target, method, body });
    if (method === 'GET' && target.endsWith('/sheets/picker')) {
      return options.picker ?? json({
        apiKey: `AIza${'e'.repeat(35)}`, appId: '123456789012', accessToken: 'ya29.test-token',
        tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (target.endsWith('/sheets/inspect')) return options.inspect ? options.inspect(body) : json(inspection());
    if (target.endsWith('/sheets/connect')) {
      return json(state('initial', {
        spreadsheetId: body.spreadsheetId, spreadsheetTitle: 'Team tracker', destination: 'selected',
        sheetId: body.sheetId, sheetTitle: 'Responses', syncedCount: 0, lastSyncedAt: null,
      }), 201);
    }
    return json(options.status ?? state('not_enabled', null));
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(SheetSync, {
    form: FORM, onClose: () => {}, isPro: true, canSyncSheets: true, needsReconnect: false,
    returnTo: '/app/library?sheets=form-1',
  })));
  for (let i = 0; i < 40; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    if (container.querySelector('.insights-footer')) break;
  }

  const view = {
    container, requests, control,
    text: () => container.textContent ?? '',
    to: suffix => requests.filter(request => request.target.endsWith(suffix)),
    button: label => [...container.querySelectorAll('button')].find(element => new RegExp(label).test(element.textContent ?? '')) ?? null,
    async click(element) {
      await act(async () => { element.click(); });
      await settle();
    },
    async press(label) {
      const button = view.button(label);
      assert.ok(button, `the "${label}" button is on the screen`);
      await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      await settle();
    },
    /** Open the chooser with `label`, then pick worksheet `index`. */
    async pickWorksheet(label = CONNECT_BUTTON, index = 0) {
      await view.press(label);
      const radio = container.querySelectorAll('input[type=radio]')[index];
      assert.ok(radio, 'each worksheet is a choice');
      await view.click(radio);
    },
  };
  t.after(async () => {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = realFetch;
    delete window.google;
  });
  return view;
}

test('an unconfigured form offers creating a file and connecting one, without claiming the whole Drive', async (t) => {
  const view = await mount(t);
  assert.ok(view.button(/Create the spreadsheet/));
  assert.ok(view.button(CONNECT_BUTTON));
  const text = view.text();
  assert.equal(/browse (your )?(entire|whole|all of your) drive/i.test(text), false);
  assert.equal(/see all (of )?your (files|drive)/i.test(text), false);
  assert.match(text, /cannot open, read or change any other file in your Drive/);
});

test('when the chooser is not configured, the option is visible but disabled, with the reason', async (t) => {
  const view = await mount(t, {
    status: state('not_enabled', null, { canPick: false, pickerProblem: 'Not set up on this server (GOOGLE_PICKER_API_KEY is not set).' }),
  });
  assert.equal(view.button(CONNECT_BUTTON).disabled, true);
  assert.match(view.text(), /GOOGLE_PICKER_API_KEY/);
});

test('connecting asks the server for a token, inspects the picked file, then the chosen worksheet by id', async (t) => {
  const view = await mount(t, { inspect: verdictFor('empty', 1) });
  await view.pickWorksheet(CONNECT_BUTTON, 1);
  assert.equal(view.to('/sheets/picker').length, 1, 'the page asks the server for a token rather than holding one');
  const inspects = view.to('/sheets/inspect');
  assert.deepEqual(inspects[0].body, { spreadsheetId: SPREADSHEET_ID });
  assert.deepEqual(inspects.at(-1).body, { spreadsheetId: SPREADSHEET_ID, sheetId: 7 }, 'the numeric worksheet id, not its name');
  assert.match(view.text(), /Team tracker/);
});

test('each verdict is shown, and an unsuitable worksheet cannot be confirmed', async (t) => {
  const cases = [
    ['empty', /“What is your name\?”/, false],
    ['compatible', /3 responses are already in it/, false],
    ['unsuitable', /content of its own/, true],
  ];
  for (const [verdict, pattern, blocked] of cases) {
    const view = await mount(t, { inspect: verdictFor(verdict) });
    await view.pickWorksheet();
    assert.match(view.text(), pattern, verdict);
    assert.equal(view.button(/Connect this worksheet/).disabled, blocked, `${verdict}: confirm ${blocked ? 'blocked' : 'allowed'}`);
  }
});

test('cancelling the chooser inspects and connects nothing', async (t) => {
  const view = await mount(t);
  view.control.cancel = true;
  await view.press(CONNECT_BUTTON);
  assert.equal(view.to('/sheets/inspect').length, 0);
  assert.equal(view.to('/sheets/connect').length, 0);
  assert.match(view.text(), CONNECT_BUTTON, 'the panel is where it was');
  assert.equal(view.container.querySelector('.sheets-achieve'), null);
});

test('a chooser or inspect refusal from the server is shown, not swallowed', async (t) => {
  const picker = await mount(t, { picker: json({ error: 'Connecting is not set up on this server.', code: 'picker_unavailable' }, 503) });
  await picker.press(CONNECT_BUTTON);
  assert.match(picker.text(), /not set up on this server/);

  const inspect = await mount(t, { inspect: () => json({ error: 'Google could not find that spreadsheet.', code: 'spreadsheet_not_found' }, 404) });
  await inspect.press(CONNECT_BUTTON);
  assert.match(inspect.text(), /could not find that spreadsheet/);
});

test('confirming sends the file and worksheet, with no replace flag, and shows the chosen destination', async (t) => {
  const view = await mount(t, { inspect: verdictFor('empty') });
  await view.pickWorksheet();
  await view.press(/Connect this worksheet/);
  assert.deepEqual(view.to('/sheets/connect')[0].body, { spreadsheetId: SPREADSHEET_ID, sheetId: 0 });
  assert.match(view.text(), /SPREADSHEET YOU CHOSE/);
  assert.match(view.text(), /tab “Responses”/);
});

test('a sync Intake created is labelled as its own', async (t) => {
  const view = await mount(t, { status: state('up_to_date', { destination: 'created' }) });
  assert.match(view.text(), /SPREADSHEET INTAKE CREATED/);
});

test('switching a live sync to another file needs an explicit yes, sent to the server as replace', async (t) => {
  const view = await mount(t, { status: state('up_to_date', { destination: 'created' }), inspect: verdictFor('empty') });
  await view.pickWorksheet(/Change destination/);
  assert.equal(view.button(/Switch to this worksheet/).disabled, true, 'the switch is not one click away');
  const acknowledge = view.container.querySelector('.sheets-acknowledge input');
  assert.ok(acknowledge, 'the confirmation checkbox is on the screen');
  await view.click(acknowledge);
  assert.equal(view.button(/Switch to this worksheet/).disabled, false);
  await view.press(/Switch to this worksheet/);
  assert.equal(view.to('/sheets/connect')[0].body.replace, true);
});

test('recovery states for a missing or changed worksheet are explained', async (t) => {
  const missing = await mount(t, { status: state('worksheet_missing') });
  assert.match(missing.text(), /The worksheet is gone/);
  assert.ok(missing.button(/Choose a worksheet to sync into/), 'the fix is one press away');
  assert.ok(missing.container.querySelector('a[href*="docs.google.com"]'));

  const unsuitable = await mount(t, { status: state('worksheet_unsuitable') });
  assert.match(unsuitable.text(), /no longer looks like Intake’s table/);
});

/**
 * The spreadsheet panel, mounted for real. Syncing runs elsewhere on a schedule, so this screen
 * carries the meaning: permission, progress, row count, and what to do when it stops.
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
const SHEETS = '/api/forms/form-1/sheets';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const state = (name, overrides = {}, canSync = true) => ({
  state: name,
  canSync,
  sync: overrides === null ? null : {
    spreadsheetId: 'SHEET_ID_1234567890abcdef',
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/SHEET_ID_1234567890abcdef/edit',
    sheetTitle: 'Responses', enabled: true, syncedCount: 0, lastSyncedAt: null, lastErrorCode: null,
    nextSyncAt: '2026-11-06T12:05:00.000Z',
    ...overrides,
  },
});

/** `status` answers the GET; `action` answers any POST or DELETE. */
async function mount(t, options = {}) {
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const target = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    requests.push({ target, method });
    if (method === 'GET') return json(options.status ?? state('not_enabled', null));
    return options.action ? options.action() : json(state('initial', { syncedCount: 0 }));
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(SheetSync, {
    form: FORM,
    onClose: () => {},
    isPro: options.isPro ?? true,
    canSyncSheets: options.canSyncSheets ?? true,
    needsReconnect: options.needsReconnect ?? false,
    returnTo: '/app/library?sheets=form-1&grant=sheets',
  })));
  for (let i = 0; i < 40; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    if (container.querySelector('.insights-footer') || container.querySelector('.insights-pro-required')) break;
  }
  const view = {
    container,
    requests,
    text: () => container.textContent ?? '',
    sent: method => requests.filter(request => request.method === method),
    link: label => [...container.querySelectorAll('a')].find(anchor => label.test(anchor.textContent ?? '')),
    button: label => [...container.querySelectorAll('button')].find(element => new RegExp(label).test(element.textContent ?? '')) ?? null,
    formAction: pattern => [...container.querySelectorAll('form')].map(form => form.getAttribute('action')).find(action => pattern.test(action ?? '')) ?? null,
    async press(label) {
      const button = view.button(label);
      assert.ok(button, `the "${label}" button is on the screen`);
      await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    },
  };
  t.after(async () => {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = realFetch;
  });
  return view;
}

test('before anything is created, the panel explains the narrow permission and sends nothing', async (t) => {
  const view = await mount(t);
  assert.match(view.text(), /cannot open,\s*read or change any other file in your Drive/);
  assert.match(view.text(), /not instant/, 'the copy never claims instant sync');
  assert.equal(view.requests.filter(request => request.method !== 'GET').length, 0, 'nothing is sent by looking');
  assert.equal(view.formAction(/\/api\/providers\/google\/extend/), null, 'the permission is already allowed');
  assert.ok(view.button('Create the spreadsheet'));
  assert.match(view.text(), /Stopping a sync never deletes the spreadsheet/);
});

test('a person without the permission is sent to Google, and only for that one permission', async (t) => {
  const view = await mount(t, { status: state('awaiting_authorization', null, false), canSyncSheets: false });
  const action = view.formAction(/\/api\/providers\/google\/extend/);
  assert.ok(action, 'the allow button is a plain form post, so the browser can follow it');
  assert.match(action, /capability=sheets/);
  assert.match(action, /return_to=%2Fapp%2Flibrary%3Fsheets%3Dform-1/);
  assert.match(action, /^\/api\/providers\/google\/extend\?/, 'and it is a same-site path');
  assert.equal(view.button('Create the spreadsheet'), null, 'nothing can be created before the permission exists');
});

test('a lapsed Google connection sends the person to reconnect, not to a new permission', async (t) => {
  const view = await mount(t, { status: state('reconnect_required', null, false), needsReconnect: true });
  assert.ok(view.formAction(/\/api\/providers\/google\/connect/));
});

test('creating a spreadsheet posts once and then shows the first sync running', async (t) => {
  const view = await mount(t);
  await view.press('Create the spreadsheet');
  assert.deepEqual(view.sent('POST').map(request => request.target), [SHEETS]);
  assert.match(view.text(), /Writing the answers you already have/);
});

test('a first sync that is still running says how much has been written and can be closed', async (t) => {
  const view = await mount(t, { status: state('syncing', { syncedCount: 240 }) });
  assert.match(view.text(), /240 written so far/);
  assert.ok(view.button('Close'));
});

test('a finished sync shows the count and a safe link to the spreadsheet', async (t) => {
  const view = await mount(t, { status: state('up_to_date', { syncedCount: 1274, lastSyncedAt: '2026-11-06T11:58:00.000Z' }) });
  assert.match(view.text(), /1,274/);
  const link = view.link(/Open the spreadsheet/);
  assert.equal(link.getAttribute('target'), '_blank');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.match(link.getAttribute('href'), /^https:\/\/docs\.google\.com\/spreadsheets\/d\//);
});

test('each button sends the right request and never creates a second spreadsheet by accident', async (t) => {
  const cases = [
    [state('up_to_date', { syncedCount: 12 }), 'Check for new responses now', 'POST', `${SHEETS}/sync`],
    [state('disabled', { enabled: false, syncedCount: 12 }), 'Resume syncing', 'POST', `${SHEETS}/enable`],
    [state('failed', { lastErrorCode: 'internal_error' }), 'Try again now', 'POST', `${SHEETS}/sync`],
    [state('destination_unavailable', { lastErrorCode: 'destination_unavailable' }), 'Start a new spreadsheet', 'POST', SHEETS],
  ];
  for (const [status, label, method, target] of cases) {
    const view = await mount(t, { status, action: () => json(state('initial', { syncedCount: 12 })) });
    await view.press(label);
    assert.deepEqual(view.sent(method).map(request => request.target), [target], label);
  }
});

test('stopping a sync sends one DELETE, keeps the spreadsheet and offers resuming', async (t) => {
  const view = await mount(t, {
    status: state('up_to_date', { syncedCount: 12 }),
    action: () => json(state('disabled', { enabled: false, syncedCount: 12 })),
  });
  await view.press('Stop syncing');
  assert.deepEqual(view.sent('DELETE').map(request => request.target), [SHEETS]);
  assert.match(view.text(), /untouched/);
  assert.ok(view.button('Resume syncing'));
});

test('problem states are explained without leaking error codes', async (t) => {
  const cases = [
    ['delayed', 'rate_limited', /Taking a short break/],
    ['permission_revoked', 'permission_revoked', /no longer lets Intake update the spreadsheet/],
    ['destination_unavailable', 'destination_unavailable', /never deletes or moves files in your Drive/],
    ['questions_changed', 'questions_changed', /mislabel/],
    ['failed', 'internal_error', /Syncing stopped/],
  ];
  for (const [name, code, pattern] of cases) {
    const view = await mount(t, { status: state(name, { lastErrorCode: code, syncedCount: 8 }) });
    assert.match(view.text(), pattern, name);
    assert.equal(view.text().includes(code), false, `${name}: no raw code on screen`);
    assert.equal(view.text().includes('429'), false);
  }
});

test('recovery actions point at the right place', async (t) => {
  const revoked = await mount(t, { status: state('permission_revoked', { lastErrorCode: 'permission_revoked' }) });
  assert.match(revoked.formAction(/\/api\/providers\/google\/extend/) ?? '', /capability=sheets/);
  const changed = await mount(t, { status: state('questions_changed', { lastErrorCode: 'questions_changed' }) });
  assert.ok(changed.button('Start a new spreadsheet'));
  const failed = await mount(t, { status: state('failed', { lastErrorCode: 'internal_error' }) });
  assert.equal(failed.link(/Check the connection/)?.getAttribute('href'), '/app/settings/connections');
});

test('a refusal from the server is shown as a sentence, never as the response body', async (t) => {
  const view = await mount(t, {
    action: () => json({ error: 'Too many requests. Wait briefly and try again.', code: 'rate_limited' }, 429),
  });
  await view.press('Create the spreadsheet');
  assert.match(view.text(), /Too many requests/);
  assert.equal(view.text().includes('GoogleSheetsApiError'), false);
  assert.equal(view.text().includes('stack'), false);
});

test('an account without Pro is pointed to billing, and nothing is created', async (t) => {
  const view = await mount(t, { isPro: false });
  assert.ok([...view.container.querySelectorAll('a')].some(anchor => anchor.getAttribute('href') === '/app/settings/billing'));
  assert.equal(view.sent('POST').length, 0);
});

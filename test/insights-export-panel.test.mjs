/**
 * Pressing "Download all responses". A download that never starts and one that half started look
 * the same from outside, so this screen names a missing permission, an empty form, and a file that
 * stopped early. The real component is mounted and the real button pressed.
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
const { Insights } = await import('../src/web/app/components/Insights.tsx');

after(() => dom.window.close());
const [realFetch, realCreate, realRevoke, realClick] = [globalThis.fetch, URL.createObjectURL, URL.revokeObjectURL, dom.window.HTMLAnchorElement.prototype.click];

const FORM = {
  id: 'form-1', provider: 'google', providerFormId: 'google-form-1', title: 'Feedback',
  status: 'created', failureStage: null, editUrl: null, responderUrl: null,
  createdAt: '2026-09-01T10:00:00.000Z', description: null, source: 'created',
  lastSyncedAt: null, archivedAt: null, updatedAt: '2026-09-01T10:00:00.000Z',
};

function ready(totalResponses = 3) {
  return {
    status: 'ready',
    formId: 'form-1',
    title: 'Feedback',
    insights: {
      totalResponses,
      truncated: false,
      questions: totalResponses === 0 ? [] : [{ id: 'q1', title: 'How was it?', kind: 'choice', answered: totalResponses, choices: [{ label: 'Good', count: totalResponses }] }],
    },
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A CSV body with the closing line the server writes. */
function csvBody(count, extra = '') {
  return `# Exported from Intake - intake.calder.click\r\n\r\nResponse ID,Submitted at\r\nr1,2026-11-06T09:00:00Z\r\n${extra}# End of export. ${count} responses written.\r\n`;
}

function csvResponse(body, filename = 'intake-form-responses-2026-11-06.csv') {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` },
  });
}

/** Mount the real modal. `exportHandler` answers the CSV request; insights answers with `insights`. */
async function mount(t, options = {}) {
  const downloads = [];
  URL.createObjectURL = () => 'blob:intake-export';
  URL.revokeObjectURL = () => {};
  // jsdom neither navigates nor records a download on click, so record it here.
  dom.window.HTMLAnchorElement.prototype.click = function click() { downloads.push({ href: this.href, download: this.download }); };

  const requests = [];
  globalThis.fetch = async (input, init) => {
    const target = String(input);
    requests.push({ target, init });
    if (target.includes('/insights/export.csv')) return options.exportHandler(target, init);
    return json(options.insights ?? ready());
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(Insights, {
    form: FORM,
    onClose: () => {},
    isPro: true,
    canReadResponses: true,
    needsReconnect: false,
    returnTo: '/app/library?insights=form-1',
  })));
  for (let i = 0; i < 40; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    if (container.querySelector('.insights-footer') || container.querySelector('.insights-pro-required')) break;
  }

  const view = {
    container,
    requests,
    downloads,
    text: () => container.textContent ?? '',
    button: () => [...container.querySelectorAll('button')].find(element => /Download all responses|Preparing CSV/.test(element.textContent ?? '')) ?? null,
    status: () => container.querySelector('.insights-export-status')?.textContent?.trim() ?? '',
    async press() {
      const button = view.button();
      assert.ok(button, 'the export button is on the screen');
      await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      for (let i = 0; i < 20; i++) {
        if (!view.button()?.textContent?.includes('Preparing')) break;
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
    },
    async restore() {
      await act(async () => root.unmount());
      container.remove();
      globalThis.fetch = realFetch;
      URL.createObjectURL = realCreate;
      URL.revokeObjectURL = realRevoke;
      dom.window.HTMLAnchorElement.prototype.click = realClick;
    },
  };
  t.after(view.restore);
  return view;
}

const NO_RESPONSES = () => json({ error: 'This form has no responses yet. Share it and responses will show up here.', code: 'no_responses' }, 404);

test('the export is one visible action, and nothing downloads until it is pressed', async t => {
  const view = await mount(t, { exportHandler: () => csvResponse(csvBody(3)) });
  assert.equal(view.container.querySelectorAll('.insights-export').length, 1);
  assert.ok(view.button());
  assert.equal(view.downloads.length, 0);
});

test('pressing the button asks for this form only and downloads the file the server named', async t => {
  const view = await mount(t, { exportHandler: () => csvResponse(csvBody(3)) });
  await view.press();
  const exportRequests = view.requests.filter(request => request.target.includes('export.csv'));
  assert.equal(exportRequests.length, 1);
  assert.equal(exportRequests[0].target, '/api/forms/form-1/insights/export.csv');
  assert.equal(exportRequests[0].init.credentials, 'same-origin', 'the request carries the session');
  assert.equal(view.downloads.length, 1);
  assert.equal(view.downloads[0].download, 'intake-form-responses-2026-11-06.csv');
  assert.match(view.status(), /intake-form-responses-2026-11-06\.csv/);
  assert.doesNotMatch(view.status(), /stopped early/i);
});

test('the row count is reported in the right number', async t => {
  for (const [count, pattern] of [[3, /3 responses/], [1, /1 response\./]]) {
    const view = await mount(t, { exportHandler: () => csvResponse(csvBody(count)) });
    await view.press();
    assert.match(view.status(), pattern);
  }
});

test('a missing permission or a dead connection offers its fix and downloads nothing', async t => {
  const permission = await mount(t, { exportHandler: () => json({ error: 'Enable response reading first.', code: 'responses_scope_required' }, 403) });
  await permission.press();
  assert.equal(permission.downloads.length, 0);
  assert.equal(permission.container.querySelector('form')?.getAttribute('action')?.startsWith('/api/providers/google/extend'), true);

  const reconnect = await mount(t, { exportHandler: () => json({ error: 'Reconnect Google Forms.', code: 'reauthorization_required' }, 403) });
  await reconnect.press();
  assert.equal(reconnect.downloads.length, 0);
  assert.match(reconnect.text(), /Connect Google Forms/);
});

test('a form with no responses disables the button, and the server’s "nothing to export" is believed', async t => {
  const empty = await mount(t, { insights: ready(0), exportHandler: NO_RESPONSES });
  assert.equal(empty.button().disabled, true);
  await empty.press();
  assert.equal(empty.downloads.length, 0);

  const stale = await mount(t, { insights: ready(3), exportHandler: NO_RESPONSES });
  await stale.press();
  assert.equal(stale.downloads.length, 0);
  assert.match(stale.status(), /no responses yet/i);
});

test('an export that stopped early is never reported as complete', async t => {
  const body = '# Exported from Intake - intake.calder.click\r\n\r\nResponse ID,Submitted at\r\nr1,2026-11-06T09:00:00Z\r\n# INCOMPLETE: 1 responses were written before this happened. Google did not answer. Export again in a few minutes.\r\n';
  const view = await mount(t, { exportHandler: () => csvResponse(body) });
  await view.press();
  assert.match(view.status(), /stopped early/i);
  assert.doesNotMatch(view.status(), /\b3 responses\b/, 'it must not claim more rows than it wrote');
});

test('a refusal, a crash or a rate limit is a plain message with no error code', async t => {
  for (const [status, pattern] of [[502, /Google did not answer/], [429, /wait a few minutes/i]]) {
    const view = await mount(t, { exportHandler: () => json({ error: 'Google did not answer. Try again shortly.' }, status) });
    await view.press();
    assert.equal(view.downloads.length, 0);
    assert.match(view.status(), pattern, String(status));
    assert.doesNotMatch(view.text(), /502|code|undefined/);
  }
});

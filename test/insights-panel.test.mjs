/**
 * What a person sees when they open Response Insights. It is the only screen that asks for a
 * permission it lacks, so it must name the permission and never ask again once it is granted. It
 * posts a plain form to the incremental authorization endpoint so the browser can reach Google.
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
const realFetch = globalThis.fetch;

const FORM = {
  id: 'form-1', provider: 'google', providerFormId: 'google-form-1', title: 'Feedback',
  status: 'created', failureStage: null, editUrl: null, responderUrl: null,
  createdAt: '2026-09-01T10:00:00.000Z', description: null, source: 'created',
  lastSyncedAt: null, archivedAt: null, updatedAt: '2026-09-01T10:00:00.000Z',
};

const RETURN_TO = '/app/library?insights=form-1&grant=responses';

const READY = {
  status: 'ready',
  formId: 'form-1',
  title: 'Feedback',
  insights: {
    totalResponses: 2,
    truncated: false,
    questions: [{ id: 'q1', title: 'How was it?', kind: 'choice', answered: 2, choices: [{ label: 'Good', count: 2 }] }],
  },
};

/** Mount the real insights modal against a stubbed server. */
async function mount(props, handler) {
  const requests = [];
  globalThis.fetch = async (input, init) => {
    const target = String(input);
    requests.push({ target, init });
    return handler(target, init);
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(Insights, {
    form: FORM,
    onClose: () => {},
    isPro: true,
    canReadResponses: null,
    needsReconnect: false,
    returnTo: RETURN_TO,
    ...props,
  })));
  for (let i = 0; i < 40; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    if (container.querySelector('.insights-footer') || container.querySelector('.insights-pro-required')) break;
  }
  return {
    container,
    requests,
    text: () => container.textContent ?? '',
    formAction: () => container.querySelector('form')?.getAttribute('action') ?? null,
    restore: async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = realFetch; },
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const SCOPE_MISSING = () => json({ error: 'Enable response summaries first.', code: 'responses_scope_required' }, 403);

test('the permission panel explains itself and posts to the extend endpoint, returning to where it started', async t => {
  for (const [label, props, handler] of [
    ['the connection says the permission is missing', { canReadResponses: false }, () => json({ error: 'nope' }, 403)],
    // The connection state can be stale; the server is the authority.
    ['the server says the permission is missing', { canReadResponses: true }, SCOPE_MISSING],
  ]) {
    const view = await mount(props, handler);
    t.after(view.restore);
    assert.match(view.text(), /Allow response reading/, label);
    assert.match(view.text(), /does not store the answers/i, label);
    assert.doesNotMatch(view.text(), /responses_scope_required/, `${label}: no raw error code`);
    const action = view.formAction();
    assert.match(action, /^\/api\/providers\/google\/extend\?/, label);
    assert.match(action, /capability=responses/);
    assert.match(action, /return_to=%2Fapp%2Flibrary%3Finsights%3Dform-1%26grant%3Dresponses/);
  }
});

test('a person who already has the permission is never asked for it again', async t => {
  const view = await mount({ canReadResponses: true }, () => json(READY));
  t.after(view.restore);
  assert.match(view.text(), /How was it\?/);
  assert.doesNotMatch(view.text(), /Allow response reading/);
  assert.equal(view.formAction(), null);
});

test('a connection that has to be made again offers the reconnect action instead', async t => {
  const view = await mount({ needsReconnect: true }, () => json({ error: 'Reconnect Google Forms first.', code: 'reauthorization_required' }, 403));
  t.after(view.restore);
  assert.match(view.formAction() ?? '', /\/api\/providers\/google\/connect\?/);
  assert.doesNotMatch(view.text(), /reauthorization_required/);
});

test('a person who is not on Pro is offered the plan, not a permission', async t => {
  const view = await mount({ isPro: false, canReadResponses: false }, () => json({ error: 'nope' }, 403));
  t.after(view.restore);
  assert.ok(view.container.querySelector('.insights-pro-required'));
  assert.doesNotMatch(view.text(), /Allow response reading/);
});

/**
 * The library passes the server-reported connection state to the insights modal. It once hard-coded
 * "response reading allowed", so the permission panel could never appear and people saw a bare error.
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
const { MemoryRouter } = await import('react-router-dom');
const { FormLibrary } = await import('../src/web/app/FormLibrary.tsx');

after(() => dom.window.close());
const realFetch = globalThis.fetch;

const FORM = {
  id: 'form-1', provider: 'google', providerFormId: 'google-form-1', title: 'Feedback', status: 'created', failureStage: null,
  editUrl: 'https://docs.google.com/forms/d/google-form-1/edit',
  responderUrl: 'https://docs.google.com/forms/d/e/google-form-1/viewform',
  createdAt: '2026-09-01T10:00:00.000Z', description: null, source: 'created',
  lastSyncedAt: null, archivedAt: null, updatedAt: '2026-09-01T10:00:00.000Z',
};

function provider(overrides = {}) {
  return {
    id: 'google', name: 'Google Forms', accountName: 'Google', description: 'Fixture provider', configured: true, setupEnv: [],
    status: 'connected', accountEmail: 'ada@gmail.com', accountLabel: 'Ada',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/forms.body'],
    scopeLabels: ['Sign you in', 'See your email', 'Create and edit your forms'],
    capabilities: [], connectedAt: '2026-09-01T10:00:00.000Z', canRefresh: true, revocation: 'supported',
    formsApi: 'supported', formsNote: 'Fixture note', permissionLinks: [],
    ...overrides,
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Mount the real library with one Google form and the given connection state. */
async function mountLibrary(connection, insightsResponse, path = '/app/library') {
  const requests = [];
  globalThis.fetch = async input => {
    const target = String(input);
    requests.push(target);
    if (target.startsWith('/api/forms/library')) return json({ forms: [FORM] });
    if (target === '/api/credits') return json({ credits: { plan: 'pro', subscriptionStatus: 'active' } });
    if (target.includes('/insights')) return insightsResponse;
    return json({}, 404);
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(MemoryRouter, { initialEntries: [path] },
    React.createElement(FormLibrary, { providers: { status: 'ready', providers: [connection] }, reloadProviders: () => {} }))));
  for (let i = 0; i < 40 && !container.textContent.includes('View insights'); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  return {
    container,
    requests,
    text: () => container.textContent ?? '',
    click: async selector => {
      const button = [...container.querySelectorAll('button')].find(node => node.textContent?.includes(selector));
      assert.ok(button, `a button labelled ${selector} must be on the page`);
      await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
      for (let i = 0; i < 40; i++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
        if (container.querySelector('.insights-pro-required') || container.querySelector('.insights-footer')) break;
      }
    },
    restore: async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = realFetch; },
  };
}

const SCOPE_MISSING = () => json({ error: 'Enable response summaries first.', code: 'responses_scope_required' }, 403);
const READY = () => json({
  status: 'ready', formId: 'form-1', title: 'Feedback',
  insights: { totalResponses: 2, truncated: false, questions: [{ id: 'q1', title: 'How was it?', kind: 'choice', answered: 2, choices: [{ label: 'Good', count: 2 }] }] },
});
const RETURN = '/app/library?insights=form-1&grant=responses&provider=google&result=';

test('a connection without the permission leads to the authorization panel, without a doomed request', async t => {
  const view = await mountLibrary(provider(), SCOPE_MISSING());
  t.after(view.restore);
  await view.click('View insights');
  assert.match(view.text(), /Allow response reading/);
  assert.doesNotMatch(view.text(), /responses_scope_required/);
  assert.equal(view.requests.some(target => target.includes('/insights')), false, 'a request certain to be refused is not made');
});

test('a connection with the permission shows the summaries', async t => {
  const view = await mountLibrary(provider({ capabilities: ['responses'] }), READY());
  t.after(view.restore);
  await view.click('View insights');
  assert.match(view.text(), /How was it\?/);
  assert.doesNotMatch(view.text(), /Allow response reading/);
});

test('coming back from the consent screen reopens the summary and says it was granted', async t => {
  const view = await mountLibrary(provider({ capabilities: ['responses'] }), READY(), `${RETURN}connected`);
  t.after(view.restore);
  assert.match(view.text(), /Google now lets Intake read the responses/);
  assert.match(view.text(), /How was it\?/, 'the summary they came back for is open');
  assert.doesNotMatch(view.text(), /Allow response reading/);
});

test('a refused permission says nothing changed', async t => {
  const view = await mountLibrary(provider(), SCOPE_MISSING(), `${RETURN}denied`);
  t.after(view.restore);
  assert.match(view.text(), /You did not allow Intake to read form responses/);
});

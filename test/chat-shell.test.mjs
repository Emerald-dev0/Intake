import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// What the conversation looks like to a person: the assistant's sentence, its question, and the composer.
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/app/forms' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.sessionStorage = dom.window.sessionStorage;
globalThis.FormData = dom.window.FormData;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = await import('react');
const { act, Suspense } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { routes } = await import('../src/web/app/routes.tsx');
const { EXAMPLE_SPECIFICATION } = await import('../src/shared/forms.ts');
const { parseFormSpecification } = await import('../src/modules/forms/validation.ts');

const SPEC = parseFormSpecification(EXAMPLE_SPECIFICATION).specification;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const draft = () => ({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', provider: 'google', version: 1, status: 'ready', specification: SPEC,
  assumptions: ['Phone number is optional.'], warnings: [], result: null, createdAt: '2026-10-24T09:00:00.000Z', updatedAt: '2026-10-24T09:00:00.000Z' });
const provider = id => ({
  id, name: { google: 'Google Forms', typeform: 'Typeform', microsoft: 'Microsoft Forms' }[id], accountName: id === 'typeform' ? 'Typeform' : 'Google account',
  description: 'Fixture provider', configured: true, setupEnv: ['FIXTURE_CLIENT_ID'], status: 'connected', accountEmail: 'ada@example.test', accountLabel: null,
  scopes: [], scopeLabels: [], connectedAt: null, canRefresh: true, revocation: 'supported', formsApi: id === 'microsoft' ? 'unsupported' : 'supported',
  formsNote: 'Fixture note', permissionLinks: [],
});

async function withPage(interpret, run) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (interpret && method === 'POST' && url === '/api/forms/interpret') return interpret();
    if (url === '/api/me') return json({ user: { id: 'u1', name: 'Test User', email: 'test@example.com' } });
    if (url === '/api/providers') return json({ providers: [provider('google'), provider('microsoft'), provider('typeform')] });
    if (url === '/api/forms' && method === 'GET') return json({ requestId: 'req_list1', forms: [] });
    if (url === '/api/credits') return json({ credits: { plan: 'free', dailyRemaining: 20, monthlyRemaining: 0, nextDailyReset: '2026-10-25T00:00:00.000Z', nextMonthlyReset: '2026-11-01T00:00:00.000Z' } });
    throw new Error(`unexpected request ${method} ${url}`);
  };
  const router = createMemoryRouter(routes, { initialEntries: ['/app/forms'] });
  const root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router }))); });
  const $ = selector => document.querySelector(selector);
  const page = {
    $, $$: selector => [...document.querySelectorAll(selector)],
    button: label => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === label),
    async until(predicate, message) {
      for (let attempt = 0; attempt < 70 && !predicate(); attempt++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      assert.ok(predicate(), `${message}\n--- page ---\n${document.body.textContent}`);
    },
    async send(value) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set.call($('#form-request'), value);
        $('#form-request').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => { $('#form-request').form.requestSubmit(); });
    },
  };
  try {
    await page.until(() => $('#form-request'), 'composer rendered');
    await run(page);
  } finally { await act(async () => root.unmount()); router.dispose(); globalThis.fetch = original; }
}

test('the empty workspace offers starters, a new-chat button, a greeting, and a composer', () => withPage(null, async page => {
  assert.ok(page.$('.ws-nav a[href="/app/forms"]'), 'a new form is one click away in the sidebar');
  assert.ok(page.$('.composer-shortcut'), 'the composer explains its keys');
  assert.ok(page.$('.msg-row--intake .msg-intake'), 'Intake opens the conversation');
  const starters = page.$$('.composer-starter');
  assert.equal(starters.length, 3, 'three real requests instead of an empty box');
  await act(async () => { starters[1].click(); });
  assert.match(page.$('#form-request').value, /Customer feedback survey/, 'a starter fills the composer');
  assert.equal(page.$('.msg-row--user'), null, 'choosing a starter does not send it');
}));

test('what the model says appears as its own message, above the artifact it describes', () => withPage(() => json({
  requestId: 'req_1', status: 'ready', draft: draft(),
  reply: 'Five questions, all required. I left phone numbers unvalidated because Google Forms cannot check them.',
}, 201), async page => {
  await page.send('Registration form with name, email and phone');
  await page.until(() => page.$('#review-title'), 'the proposal renders');
  const spoken = page.$$('.msg-row--intake .msg-intake').find(bubble => bubble.textContent.includes('Five questions, all required'));
  assert.ok(spoken, 'the model sentence is rendered as a chat bubble');
  assert.equal(spoken.className.includes('msg-wide'), false, 'words stay a message, not a full-width card');
  assert.match(page.$('.msg-row--user .msg-user').textContent, /Registration form with name/, 'the person\'s words are intact');
  const rows = page.$$('.msg-row');
  const spokenIndex = rows.findIndex(row => row.textContent.includes('Five questions, all required'));
  const reviewIndex = rows.findIndex(row => row.querySelector('#review-title'));
  assert.ok(spokenIndex >= 0 && reviewIndex > spokenIndex, 'the sentence introduces the proposal');
}));

test('a clarifying question reads as one question, with Intake explaining why first', () => withPage(() => json({
  requestId: 'req_2', status: 'needs_clarification', reply: 'Happy to build that. I need one thing first.', question: 'Which departments should appear in the list?',
}), async page => {
  await page.send('A department sign-up form');
  await page.until(() => page.$('.msg-question'), 'the question renders in the thread');
  assert.ok(page.$$('.msg-row--intake .msg-intake').some(bubble => bubble.textContent.includes('I need one thing first')), 'the explanation is its own message, not folded into the question');
  assert.match(page.$('.msg-question').textContent, /Which departments should appear/);
  assert.ok(page.button('Continue →'), 'the composer switches to answering instead of starting over');
}));

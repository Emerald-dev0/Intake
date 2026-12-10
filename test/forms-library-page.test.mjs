import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// DOM globals must exist before React is imported.
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/app/library' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, location: dom.window.location, sessionStorage: dom.window.sessionStorage, FormData: dom.window.FormData, IS_REACT_ACT_ENVIRONMENT: true });

const React = await import('react');
globalThis.React = React;
const { act, Suspense } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { routes } = await import('../src/web/app/routes.tsx');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const FORM_1 = {
  id: 'form-1', provider: 'google', providerFormId: '1FAfakeForm0001abcdefghijklmnop',
  title: 'Project Registration', description: 'Register for final-year project showcase.',
  status: 'created', failureStage: null,
  editUrl: 'https://docs.google.com/forms/d/1FAfakeForm0001abcdefghijklmnop/edit',
  responderUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSfake1/viewform',
  source: 'created', lastSyncedAt: '2026-10-01T09:00:00.000Z', archivedAt: null,
  createdAt: '2026-09-28T09:00:00.000Z', updatedAt: '2026-10-01T09:00:00.000Z',
};
const FORM_2 = {
  ...FORM_1, id: 'form-2', providerFormId: '1FAfakeForm0002qrstuvwxyz123456',
  title: 'Faculty Feedback Survey', description: 'Anonymous faculty teaching feedback.',
  editUrl: 'https://docs.google.com/forms/d/1FAfakeForm0002qrstuvwxyz123456/edit',
  responderUrl: 'https://docs.google.com/forms/d/e/1FAIpQLSfake2/viewform',
  source: 'imported', lastSyncedAt: null, createdAt: '2026-09-29T11:00:00.000Z', updatedAt: '2026-09-29T11:00:00.000Z',
};

const provider = (id, overrides = {}) => ({
  id, name: id === 'google' ? 'Google Forms' : 'Microsoft Forms', accountName: id === 'google' ? 'Google account' : 'Microsoft account',
  description: 'Fixture provider', configured: true, setupEnv: ['GOOGLE_OAUTH_CLIENT_ID'], status: 'connected',
  accountEmail: 'ada@gmail.test', accountLabel: null, scopes: [], scopeLabels: [], connectedAt: null, canRefresh: true,
  revocation: 'supported', formsApi: id === 'google' ? 'supported' : 'unsupported', formsNote: 'Fixture note', permissionLinks: [],
  ...overrides,
});

async function withLibraryPage({ handlers = {}, forms = [FORM_1, FORM_2], google = {} }, run) {
  sessionStorage.clear();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const parsed = new URL(url, 'http://localhost');
    const path = parsed.pathname;
    const custom = handlers[`${method} ${url}`] || handlers[`${method} ${path}`];
    if (custom) return custom(init);
    if (path === '/api/me') return json({ user: { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com' } });
    if (path === '/api/providers') return json({ providers: [provider('google', google), provider('microsoft')] });
    if (path === '/api/forms/library' && method === 'GET') {
      const q = parsed.searchParams.get('query')?.toLowerCase();
      return json({ requestId: 'req_lib_list', forms: q ? forms.filter(f => `${f.title} ${f.description ?? ''}`.toLowerCase().includes(q)) : forms });
    }
    if (path === '/api/forms' && method === 'GET') return json({ requestId: 'req_forms_list', forms });
    throw new Error(`Unhandled fetch: ${method} ${url}`);
  };

  const router = createMemoryRouter(routes, { initialEntries: ['/app/library'] });
  const root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router })));
  });
  const page = {
    router,
    text: () => document.body.textContent,
    $: selector => document.querySelector(selector),
    $$: selector => [...document.querySelectorAll(selector)],
    button: label => [...document.querySelectorAll('button')].find(b => b.textContent.trim().includes(label)),
    async until(predicate, message) {
      for (let attempt = 0; attempt < 70 && !predicate(); attempt++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
      assert.ok(predicate(), `${message}\n--- page content ---\n${document.body.textContent}`);
    },
    async click(element) {
      assert.ok(element, 'expected element to click');
      await act(async () => { element.click(); });
    },
    async type(element, value) {
      assert.ok(element, 'expected input element');
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(element, value);
        element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    openDetails: () => page.click(page.$$('button').find(b => b.textContent.trim() === 'View details')),
  };
  try {
    await page.until(() => page.$('#library-search') || page.$('.library-head'), 'library page rendered');
    return await run(page);
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    globalThis.fetch = original;
    sessionStorage.clear();
  }
}

test('the library lists saved forms with their source, real dates and links that open in a new tab', () =>
  withLibraryPage({}, async page => {
    assert.equal(page.router.state.location.pathname, '/app/library');
    for (const text of [/Project Registration/, /Faculty Feedback Survey/, /Register for final-year project showcase/, /Imported/, /Published/, /Created Sep 28, 2026/, /Verified Oct 1, 2026/]) {
      assert.match(page.text(), text);
    }
    const openLinks = page.$$('a[href*="docs.google.com/forms"]');
    assert.ok(openLinks.length >= 2);
    assert.equal(openLinks[0].target, '_blank');
  }));

test('search filters cards by title, and clearing it restores them', () =>
  withLibraryPage({}, async page => {
    await page.type(page.$('#library-search'), 'Project');
    await page.until(() => page.$$('.library-card').length === 1, 'only one form matches');
    assert.equal(page.text().includes('Faculty Feedback Survey'), false);
    await page.click(page.$('.library-search-clear'));
    await page.until(() => page.$$('.library-card').length === 2, 'all forms restored');
  }));

test('the details view shows the form id, checks live status and archives', () =>
  withLibraryPage({
    handlers: {
      'POST /api/forms/library/form-1/refresh': () => json({ requestId: 'req_ref1', ok: true, status: 'accessible', form: { ...FORM_1, title: 'Project Registration (Verified Live)' } }),
      'POST /api/forms/library/form-1/archive': () => json({ requestId: 'req_arch1', ok: true, archived: true }),
    },
  }, async page => {
    await page.openDetails();
    await page.until(() => page.$('#details-title'), 'details modal opened');
    assert.match(page.text(), /1FAfakeForm0001abcdefghijklmnop/);
    await page.click(page.button('Check live status ↻'));
    await page.until(() => page.text().includes('Form is accessible and accepting responses'), 'live status verified');
    await page.click(page.button('Archive form'));
    await page.until(() => page.button('Restore to active library'), 'form marked archived');
  }));

test('removing from the library needs confirmation that says the Google Form itself is kept', () =>
  withLibraryPage({ handlers: { 'DELETE /api/forms/library/form-1': () => json({ requestId: 'req_del1', ok: true, removed: true, message: 'Form removed from Intake library.' }) } }, async page => {
    await page.openDetails();
    await page.until(() => page.button('Remove from Intake'), 'details modal opened');
    await page.click(page.button('Remove from Intake'));
    await page.until(() => page.$('#confirm-remove-title'), 'confirmation dialog appears');
    assert.match(page.text(), /The external Google Form will NOT be deleted/);
    assert.ok(page.button('Keep in library'));
    await page.click(page.button('Yes, remove from Intake'));
    await page.until(() => page.$$('.library-card').length === 1, 'card removed from list');
    assert.equal(page.text().includes('Project Registration'), false);
    assert.match(page.text(), /Faculty Feedback Survey/);
  }));

test('library mutations show failures and do not optimistically change local state', () =>
  withLibraryPage({
    handlers: {
      'POST /api/forms/library/form-1/archive': () => json({ error: 'Archive is temporarily unavailable.' }, 503),
      'DELETE /api/forms/library/form-1': () => json({ error: 'Removal is temporarily unavailable.' }, 503),
    },
  }, async page => {
    await page.openDetails();
    await page.until(() => page.button('Archive form'), 'details modal opened');
    await page.click(page.button('Archive form'));
    await page.until(() => page.text().includes('Archive is temporarily unavailable.'), 'archive failure is visible');
    assert.ok(page.button('Archive form'), 'failed archive did not alter the local record');
    await page.click(page.button('Remove from Intake'));
    await page.until(() => page.button('Yes, remove from Intake'), 'confirmation dialog opened');
    await page.click(page.button('Yes, remove from Intake'));
    await page.until(() => page.text().includes('Removal is temporarily unavailable.'), 'remove failure is visible');
    assert.equal(page.$$('.library-card').length, 2, 'failed removal did not hide the form');
    assert.ok(page.$('#confirm-remove-title'), 'confirmation remains open so the user can retry or cancel');
  }));

test('Edit with Intake opens the edit workspace for that form', () =>
  withLibraryPage({}, async page => {
    await page.click(page.$$('button').find(b => b.textContent.trim() === 'Edit with Intake'));
    await page.until(() => page.router.state.location.pathname === '/app/forms/edit', 'navigated to the update page');
    assert.equal(page.router.state.location.state?.initialRecordId, 'form-1');
  }));

test('an empty library offers create and import', () =>
  withLibraryPage({ forms: [] }, async page => {
    assert.ok(page.button('Create your first form →'));
    assert.ok(page.button('Import an existing form'));
  }));

test('with Google disconnected, a link to connect shows and saved forms stay visible', () =>
  withLibraryPage({ google: { status: 'not_connected', accountEmail: null } }, async page => {
    assert.ok(page.$('a[href="/app/settings/connections"]'));
    assert.match(page.text(), /Project Registration/);
    assert.match(page.text(), /Faculty Feedback Survey/);
  }));

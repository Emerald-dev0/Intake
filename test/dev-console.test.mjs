import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/app/developers', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { DevelopersWorkspacePage, DeveloperFormPage } = await import('../src/web/app/DevelopersConsole.tsx');

after(() => dom.window.close());
const realFetch = globalThis.fetch;

const PROJECT = {
  id: 'dev_proj_1', name: 'Checkout app', slug: 'checkout-app', description: null,
  status: 'active', createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z',
};
const FORM = {
  id: 'dev_form_1', projectId: 'dev_proj_1', name: 'Waitlist', slug: 'waitlist',
  status: 'published', createdAt: '2026-10-29T00:00:00.000Z', updatedAt: '2026-10-29T00:00:00.000Z',
};
const DEFINITION = {
  fields: [
    { id: 'email', type: 'email', label: 'Email', description: null, required: true, options: [], placeholder: null },
    { id: 'size', type: 'dropdown', label: 'Team size', description: null, required: false, options: ['1-10', '11-50'], placeholder: null },
  ],
  theme: { mode: 'system', primary: '#ff5a1f', background: '#ffffff', text: '#1a1b18', border: '#d8d4cc', fontFamily: null, radius: 8, transparentBackground: false },
  submitLabel: null,
  successMessage: null,
};

const version = (id, number, state) => ({
  id, formId: FORM.id, version: number, definition: DEFINITION, state,
  createdAt: '2026-10-29T00:00:00.000Z', publishedAt: state === 'published' ? '2026-10-29T00:00:00.000Z' : null,
});

function respond(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A fetch that answers the developer API, and records what was called. */
function fakeFetch({ projects = [PROJECT], forms = [FORM], detail, calls = [] } = {}) {
  return async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? 'GET', body: init.body ?? null });
    if (url.endsWith('/api/dev/projects') && (init.method ?? 'GET') === 'GET') return respond({ projects });
    if (url.endsWith('/api/dev/projects') && init.method === 'POST') return respond({ project: { ...PROJECT, name: 'Created' } }, 201);
    if (url.includes('/api/dev/projects/') && url.endsWith('/forms') && init.method === 'POST') return respond({ form: FORM, project: PROJECT, publishedVersion: null, draftVersion: null, versions: [] }, 201);
    if (url.includes('/api/dev/projects/') && url.endsWith('/forms/propose') && init.method === 'POST') {
      return respond({
        status: 'ready',
        reply: 'Here are the questions your form asks.',
        description: '',
        form: {
          form: { ...FORM, name: 'Beta application', status: 'draft' },
          project: PROJECT,
          publishedVersion: null,
          draftVersion: { id: 'dev_ver_2', formId: FORM.id, version: 1, state: 'draft', definition: DEFINITION, createdAt: FORM.createdAt, publishedAt: null },
          versions: [],
        },
        cost: { credits: 2, status: 'charged' },
      }, 201);
    }
    if (url.includes('/api/dev/projects/')) return respond({ project: PROJECT, forms });
    if (/\/api\/dev\/forms\/dev_form_1\/(publish|state)$/.test(url)) return respond(detail ?? { form: FORM, project: PROJECT, publishedVersion: null, draftVersion: null, versions: [] });
    if (url.includes('/api/dev/forms/dev_form_1/submissions')) {
      return respond({
        items: [
          { id: 'sub_1', formId: 'dev_form_1', formVersionId: 'dev_ver_1', projectId: 'dev_proj_1', answers: { email: 'ada@example.com' }, source: {}, idempotencyKey: null, submittedAt: '2026-10-29T10:00:00.000Z' },
        ],
        total: 1,
        perDay: [{ day: '2026-10-29', count: 1 }],
      });
    }
    if (url.endsWith('/api/dev/forms/dev_form_1') && init.method === 'DELETE') return respond({ deleted: true });
    if (url.endsWith('/api/dev/forms/dev_form_1')) {
      const [published, draft] = [version('dev_ver_1', 1, 'published'), version('dev_ver_2', 2, 'draft')];
      return respond(detail ?? { form: FORM, project: PROJECT, publishedVersion: published, draftVersion: draft, versions: [draft, published] });
    }
    return respond({ error: 'not_found' }, 404);
  };
}

async function mount(t, element, { fetchImpl, path = '/app/developers' } = {}) {
  globalThis.fetch = fetchImpl ?? fakeFetch();
  const router = createMemoryRouter(
    [{ path: '/app/developers', element }, { path: '/app/developers/forms/:formId', element }],
    { initialEntries: [path] },
  );
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  t.after(async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = realFetch; });
  const view = {
    container,
    text: () => container.textContent ?? '',
    button: label => [...container.querySelectorAll('button')].find(button => button.textContent === label),
    async click(target) {
      const element = typeof target === 'string' ? view.button(target) : target;
      assert.ok(element, `"${target}" is on the screen`);
      await act(async () => { element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    },
    async type(element, value) {
      const proto = element.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement : dom.window.HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(element, value);
        element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
  };
  return view;
}
const workspace = (t, options) => mount(t, React.createElement(DevelopersWorkspacePage), options);
const formPage = (t, options = {}) => mount(t, React.createElement(DeveloperFormPage), { path: '/app/developers/forms/dev_form_1', ...options });

test('the workspace lists projects and forms, says when empty, and explains a failure with a retry', async t => {
  const full = await workspace(t);
  assert.match(full.text(), /Checkout app/);
  assert.match(full.text(), /Waitlist/);
  assert.match(full.text(), /Published/);

  const empty = await workspace(t, { fetchImpl: fakeFetch({ projects: [], forms: [] }) });
  assert.match(empty.text(), /No projects yet/);

  const failing = async () => respond({ error: 'storage_unavailable', message: 'Intake is temporarily unavailable. Please try again later.' }, 503);
  const broken = await workspace(t, { fetchImpl: failing });
  assert.match(broken.text(), /temporarily unavailable/);
  assert.ok(broken.button('Try again'));
});

test('a published form shows its questions, versions, allowed moves, address, answers and export', async t => {
  const view = await formPage(t);
  const text = view.text();
  for (const pattern of [/Email/, /Team size/, /Version 1/, /Version 2/, /\/forms\/checkout-app\/waitlist/, /1 answer/, /ada@example\.com/]) {
    assert.match(text, pattern);
  }
  assert.match(text, /<iframe src="https:\/\/intake.test\/embed\/forms\/checkout-app\/waitlist"/);
  // A published form may be paused, closed or archived, and nothing else.
  assert.deepEqual([...view.container.querySelectorAll('.dev-actions button')].map(button => button.textContent).sort(), ['Archive', 'Close', 'Pause']);
  // The copy button must not claim success before it has succeeded.
  assert.ok(view.button('Copy'));
  assert.equal(view.button('Copied'), undefined);
  assert.match(view.container.querySelector('a[download]').getAttribute('href'), /submissions\.csv$/);
  // A live form cannot be deleted until it is closed.
  assert.match(text, /is live, so it cannot be deleted yet/);
  assert.equal(view.button('Delete this form'), undefined);
});

test('the builder lists the questions and opens the one you pick', async t => {
  const view = await formPage(t);
  const rows = [...view.container.querySelectorAll('.dev-list--builder .dev-list__row')];
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /Email/);
  await view.click(rows[1]);
  assert.match(view.text(), /Edit: Team size/);
  assert.ok(view.container.querySelector('.dev-editor .dev-textarea'), 'the options of a choice field can be edited');
});

test('a draft offers no lifecycle moves', async t => {
  const draft = { ...FORM, status: 'draft' };
  const view = await formPage(t, {
    fetchImpl: fakeFetch({ detail: { form: draft, project: PROJECT, publishedVersion: null, draftVersion: version('dev_ver_1', 1, 'draft'), versions: [version('dev_ver_1', 1, 'draft')] } }),
  });
  assert.equal(view.container.querySelectorAll('section[aria-labelledby="dev-form-actions"] .dev-actions button').length, 0);
  assert.match(view.text(), /not public yet/);
});

test('deleting a closed form needs its address typed, and the server is told the confirmation', async t => {
  const calls = [];
  const published = version('dev_ver_1', 1, 'published');
  const view = await formPage(t, {
    fetchImpl: fakeFetch({ calls, detail: { form: { ...FORM, status: 'closed' }, project: PROJECT, publishedVersion: published, draftVersion: null, versions: [published] } }),
  });
  await view.click('Delete this form');
  const input = view.container.querySelector('.dev-danger input');
  assert.ok(input, 'the panel asks for the address');
  assert.equal(view.button('Delete for good').disabled, true, 'it cannot be pressed with the wrong address');

  await view.type(input, 'waitlist');
  assert.equal(view.button('Delete for good').disabled, false);
  await view.click('Delete for good');
  const deletion = calls.find(call => call.method === 'DELETE');
  assert.equal(JSON.parse(deletion.body).confirm, 'waitlist');
});

test('creating a project goes through the server', async t => {
  const calls = [];
  const view = await workspace(t, { fetchImpl: fakeFetch({ calls }) });
  await view.type(view.container.querySelector('.dev-field input'), 'New project');
  await view.click('Create project');
  const created = calls.find(call => call.method === 'POST' && call.url.endsWith('/api/dev/projects'));
  assert.equal(JSON.parse(created.body).name, 'New project');
});

test('a starter template fills the box, and nothing is proposed until asked', async t => {
  const calls = [];
  const proposals = () => calls.filter(call => call.method === 'POST' && call.url.endsWith('/forms/propose'));
  const view = await workspace(t, { fetchImpl: fakeFetch({ calls }) });
  await view.click('Describe it');
  await view.click('Waitlist');
  assert.match(view.container.querySelector('.dev-compose textarea').value, /waitlist/i);
  assert.equal(proposals().length, 0, 'nothing was sent');
  await view.click('Write the questions');
  assert.match(JSON.parse(proposals()[0].body).request, /waitlist/i);
});

test('a described form is proposed by the server and shown, with its price, before publishing', async t => {
  const calls = [];
  const view = await workspace(t, { fetchImpl: fakeFetch({ calls }) });
  await view.click('Describe it');
  await view.type(view.container.querySelector('.dev-compose textarea'), 'a sign-up form for our design partners');
  await view.click('Write the questions');
  const proposal = calls.find(call => call.method === 'POST' && call.url.endsWith('/forms/propose'));
  assert.equal(JSON.parse(proposal.body).request, 'a sign-up form for our design partners');
  assert.match(view.text(), /Here are the questions your form asks/);
  assert.match(view.text(), /Team size/);
  assert.match(view.text(), /2 credits/);
});

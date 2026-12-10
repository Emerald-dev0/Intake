import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/forms/checkout-app/waitlist', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { HostedFormPage } = await import('../src/web/marketing/HostedFormPage.tsx');

after(() => dom.window.close());
const realFetch = globalThis.fetch;

const DEFINITION = {
  fields: [
    { id: 'email', type: 'email', label: 'Email', description: 'We only use it to reply.', required: true, options: [], placeholder: null },
    { id: 'name', type: 'short_text', label: 'Name', description: null, required: false, options: [], placeholder: null },
    { id: 'size', type: 'single_choice', label: 'Team size', description: null, required: false, options: ['1-10', '11-50'], placeholder: null },
    { id: 'tags', type: 'multiple_choice', label: 'Interests', description: null, required: false, options: ['docs', 'api'], placeholder: null },
    { id: 'notes', type: 'long_text', label: 'Anything else', description: null, required: false, options: [], placeholder: null },
  ],
  theme: { mode: 'dark', primary: '#ff5a1f', background: '#101210', text: '#f2efe6', border: '#333333', fontFamily: 'Inter', radius: 14, transparentBackground: true },
  submitLabel: 'Join the list',
  successMessage: 'You are on the list. We will be in touch.',
};

function payload(definition = DEFINITION) {
  return { form: { name: 'Waitlist', slug: 'waitlist', projectSlug: 'checkout-app', version: 1 }, definition };
}

async function mount(props, { fetchImpl } = {}) {
  const calls = [];
  globalThis.fetch = fetchImpl ?? (async (input, init = {}) => {
    calls.push({ url: String(input), method: init.method ?? 'GET', headers: init.headers ?? {} });
    return new Response(JSON.stringify(payload()), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(HostedFormPage, props)));
  return {
    container,
    calls,
    text: () => container.textContent ?? '',
    restore: async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = realFetch; },
  };
}

const WAITLIST = { projectSlug: 'checkout-app', formSlug: 'waitlist' };

async function submitWith(view, email) {
  if (email !== undefined) {
    const input = view.container.querySelector('input[type="email"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, email);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  }
  const form = view.container.querySelector('form');
  await act(async () => { form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
  return view.calls.filter(call => call.method === 'POST');
}

test('the form renders every field type with its theme as variables', async t => {
  const view = await mount(WAITLIST);
  t.after(view.restore);
  assert.match(view.text(), /Waitlist/);
  for (const selector of ['input[type="email"]', 'input[type="text"]', 'textarea']) assert.ok(view.container.querySelector(selector), selector);
  assert.ok(view.container.querySelectorAll('input[type="radio"]').length >= 2);
  assert.ok(view.container.querySelectorAll('input[type="checkbox"]').length >= 2);
  assert.ok(view.container.querySelectorAll('[id^="hf-field-"]').length >= 3);
  // An iframe cannot inherit CSS, so the theme travels as variables.
  const root = view.container.querySelector('.hf');
  assert.equal(root.style.getPropertyValue('--hf-primary'), '#ff5a1f');
  assert.equal(root.style.getPropertyValue('--hf-radius'), '14px');
  assert.equal(root.style.getPropertyValue('--hf-font'), 'Inter');
});

test('an empty required field or a bad email is refused before anything is sent', async t => {
  for (const [email, message] of [[undefined, /needs an answer/], ['not-an-email', /does not look like an email/]]) {
    const view = await mount(WAITLIST);
    t.after(view.restore);
    assert.equal((await submitWith(view, email)).length, 0, `${email}: nothing was sent`);
    assert.match(view.text(), message);
  }
});

test('a good answer is sent once, with an idempotency key, and the thank-you is shown', async t => {
  const view = await mount(WAITLIST);
  t.after(view.restore);
  const posts = await submitWith(view, 'someone@example.com');
  assert.equal(posts.length, 1);
  assert.ok(posts[0].headers['Idempotency-Key'], 'a retry is not a second answer');
  assert.match(view.text(), /You are on the list/);
});

test('a missing form shows no empty box, and a load failure says so', async t => {
  const missing = await mount({ ...WAITLIST, formSlug: 'gone' }, {
    fetchImpl: async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }),
  });
  t.after(missing.restore);
  assert.match(missing.text(), /no form at this address/);
  assert.equal(missing.container.querySelector('form'), null);

  const offline = await mount(WAITLIST, { fetchImpl: async () => { throw new Error('offline'); } });
  t.after(offline.restore);
  assert.match(offline.text(), /having a moment/);
});

test('the hosted page has a title, canonical address and description', async t => {
  const view = await mount(WAITLIST);
  t.after(view.restore);
  assert.equal(document.title, 'Waitlist · Intake');
  assert.equal(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'), 'https://intake.test/forms/checkout-app/waitlist');
  assert.match(document.head.querySelector('meta[name="description"]')?.getAttribute('content'), /Waitlist · a form hosted by Intake/);
});

test('the embed variant is kept out of search results and carries no site chrome', async t => {
  const view = await mount({ ...WAITLIST, variant: 'embed' });
  t.after(view.restore);
  assert.equal(document.head.querySelector('meta[name="robots"]')?.getAttribute('content'), 'noindex, nofollow');
  assert.equal(view.container.querySelector('.hf__footnote'), null);
  assert.equal(view.container.querySelector('.hf__byline'), null);
  assert.ok(view.container.querySelector('.hf--embed'));
});

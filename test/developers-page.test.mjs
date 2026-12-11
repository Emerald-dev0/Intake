import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/developers', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { DevelopersPage } = await import('../src/web/marketing/DevelopersPage.tsx');
const { SITE_URL } = await import('../src/shared/content/site.ts');

after(() => dom.window.close());
const realFetch = globalThis.fetch;

async function mount({ path = '/developers' } = {}) {
  globalThis.fetch = async input => {
    if (String(input).startsWith('/api/analytics')) return new Response('', { status: 204 });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const router = createMemoryRouter([{ path: '/developers', element: React.createElement(DevelopersPage) }], { initialEntries: [path] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  return {
    container,
    text: () => container.textContent ?? '',
    restore: async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = realFetch; },
  };
}

const capabilities = (view, status) => [...view.container.querySelectorAll('.mk-dev__capabilities li')]
  .filter(node => node.querySelector(`.mk-dev__status--${status}`))
  .map(node => node.querySelector('h3')?.textContent);

test('every capability carries a status, and what claims to ship is pinned exactly', async t => {
  const view = await mount();
  t.after(view.restore);
  const labels = [...view.container.querySelectorAll('.mk-dev__status')].map(node => node.textContent);
  assert.ok(labels.length >= 8);
  assert.ok(labels.includes('Building'));
  // The badge is the promise: a capability moves to "Shipping" only when it works.
  assert.deepEqual(capabilities(view, 'shipping'), [
    'Projects, forms and versions',
    'A hosted form page and an embed snippet',
    'Describe the form in a sentence',
    'The field types developers actually use',
    'Submissions validated on the server',
    'A response inbox with search, filters and CSV export',
    'Pause, close, reopen, archive and delete without a redeploy',
    'AI summaries on the credits you already have',
    'Per-project usage you can look at',
    'Answer notices on your terms',
  ]);
  assert.deepEqual(capabilities(view, 'not-promised'), ['Webhooks to your own backend', 'A JavaScript SDK and API keys']);
  // The workspace is open today; the page must not say it is still to come.
  assert.doesNotMatch(view.text(), /when it opens/);
  const links = [...view.container.querySelectorAll('a')].map(node => node.getAttribute('href'));
  assert.ok(links.includes('/auth/sign-up'), 'the way in is an account, not a waitlist');
  assert.ok(links.includes('/changelog'));
});

test('the page carries its own metadata and FAQ structured data matching what it shows', async t => {
  const view = await mount();
  t.after(view.restore);
  assert.match(document.title, /Developers/);
  assert.equal(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'), `${SITE_URL}/developers`);
  const meta = name => document.head.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute('content');
  assert.equal(meta('og:url'), `${SITE_URL}/developers`);
  assert.ok(meta('description')?.length > 60);

  const parsed = JSON.parse(document.head.querySelector('script[type="application/ld+json"]').textContent);
  assert.equal(parsed['@type'], 'FAQPage');
  const shown = [...view.container.querySelectorAll('.mk-faq-item h3 button span:first-child')].map(node => node.textContent);
  assert.deepEqual(parsed.mainEntity.map(entry => entry.name), shown);
});

test('the developer questions open one at a time', async t => {
  const view = await mount();
  t.after(view.restore);
  const [first, second] = view.container.querySelectorAll('.mk-faq-item button');
  assert.ok(view.container.querySelectorAll('.mk-faq-item button').length >= 5);
  assert.equal(first.getAttribute('aria-expanded'), 'true');
  await act(async () => { second.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  assert.equal(second.getAttribute('aria-expanded'), 'true');
  assert.equal(first.getAttribute('aria-expanded'), 'false');
});

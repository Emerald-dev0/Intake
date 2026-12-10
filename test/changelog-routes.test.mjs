import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DEFAULT_SITE_URL } from '../src/shared/site-url.ts';

// A release document is stored at an address ending in `index.html`, and a reader arriving there
// used to be told the page did not exist. These tests mount the real route table, not a copy.
// Serve this suite from Intake's own origin: an unknown address is only a 404 on the site's own
// host. A preview host that re-serves the document gets the homepage instead (see preview-fallback).
const dom = new JSDOM('<div id="root"></div>', { url: `${DEFAULT_SITE_URL}/changelog`, pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act, Suspense } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { routes } = await import('../src/web/app/routes.tsx');

after(() => dom.window.close());

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const LIVE_RELEASE = {
  slug: 'a-live-release', title: 'A live release', summary: 'Something that shipped yesterday.',
  body: '## What changed\nA live release exists.', categories: ['feature'], releaseDate: '2026-10-28',
  publishedAt: '2026-10-28T09:00:00.000Z', links: [{ label: 'Changelog', url: '/changelog' }], heroImageUrl: null,
};
const API = { '/api/releases/a-live-release': { release: LIVE_RELEASE }, '/api/releases': { releases: [LIVE_RELEASE], total: 1 } };

/** Mount the real routes at one address; lazy pages settle over a few turns, so wait for `expect`. */
async function mount(t, path, expect) {
  const original = globalThis.fetch;
  globalThis.fetch = async input => {
    const target = String(input);
    if (target.startsWith('/api/analytics')) return new Response('', { status: 204 });
    return API[target] ? json(API[target]) : json({ error: 'not found' }, 404);
  };
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = original; });
  await act(async () => root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router }))));
  for (let i = 0; i < 40 && !container.textContent.includes(expect); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  return { text: () => container.textContent ?? '', pathname: () => router.state.location.pathname };
}

test('a release opens at the address its document is served from, and settles on its permanent address', async t => {
  const view = await mount(t, '/changelog/a-live-release/index.html', 'Something that shipped yesterday');
  assert.match(view.text(), /Something that shipped yesterday/);
  assert.doesNotMatch(view.text(), /Page not found/);
  assert.equal(view.pathname(), '/changelog/a-live-release', 'the link a reader copies is the one that keeps working');
});

test('the changelog index opens at the address its own document is served from', async t => {
  const view = await mount(t, '/changelog/index.html', 'A live release');
  assert.match(view.text(), /A live release/);
  assert.doesNotMatch(view.text(), /Loading the release/, 'the index is not a hunt for a release called "index.html"');
  assert.equal(view.pathname(), '/changelog');
});

test('an address that is not a release document is still a not-found page', async t => {
  const view = await mount(t, '/changelog/a-release/extra/index.html', 'Page not found');
  assert.match(view.text(), /Page not found/);
});

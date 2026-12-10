import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from '../src/web/app/routes.tsx';

// A preview tool re-serves the document from its own host and path, so the router wakes on a
// pathname Intake does not know. That used to show "Page not found" instead of the homepage.
const dom = new JSDOM('<div id="root"></div>', { url: 'https://preview.example/proxy/https/intake', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('a document re-served from another host shows the homepage, not a 404', async () => {
  const original = globalThis.fetch;
  // The preview proxy answers every API call with a 404; the page must survive it.
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  const router = createMemoryRouter(routes, { initialEntries: ['/proxy/https/intake'] });
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => { root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router }))); });
    for (let i = 0; i < 60 && !document.querySelector('#main h1'); i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    }
    const text = document.body.textContent ?? '';
    assert.doesNotMatch(text, /Page not found/, 'a preview host is not a mistyped address');
    assert.equal(document.querySelectorAll('#main h1').length, 1);
    assert.equal(document.querySelector('.site-nav__actions .site-button--primary')?.getAttribute('href'), '/auth/sign-up');
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    globalThis.fetch = original;
  }
});

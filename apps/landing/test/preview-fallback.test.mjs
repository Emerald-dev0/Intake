import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from '../src/app/routes.tsx';

/**
 * A preview tool does not load this site from `/`. It fetches the document, re-serves it under its
 * own address — a proxy path, or a sandboxed frame — and the router then wakes up on a pathname
 * that belongs to the tool. Every address Intake knows is unreachable from there, so the catch-all
 * used to answer with "Page not found" while somebody was trying to look at the homepage.
 *
 * The document here is served from a host that is not Intake's, which is the case that matters.
 */
const dom = new JSDOM('<div id="root"></div>', { url: 'https://preview.example/proxy/https/intake', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('a document re-served from another host shows the homepage, not a 404', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async target => {
    // The preview proxy answers for this host, so every API call here fails. The page must survive it.
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const router = createMemoryRouter(routes, { initialEntries: ['/proxy/https/intake'] });
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => {
      root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router })));
    });
    for (let i = 0; i < 60 && !document.querySelector('#main-content h1'); i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    }
    const text = document.body.textContent ?? '';
    assert.doesNotMatch(text, /Page not found/, 'a preview host is not a mistyped address');
    assert.match(text, /Tell Intake what you need/, 'the homepage is what a preview is asking for');
    assert.equal(document.querySelectorAll('#main-content h1').length, 1);
    // The signed-out call to action is the one to show when the session cannot be read at all.
    assert.equal(document.querySelector('.mk-header__actions .mk-button--nav')?.getAttribute('href'), '/auth/sign-up');
  } finally {
    await act(async () => root.unmount());
    router.dispose();
    globalThis.fetch = original;
  }
});

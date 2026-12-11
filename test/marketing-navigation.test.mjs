import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from '../src/web/app/routes.tsx';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function waitFor(selector) {
  for (let attempt = 0; attempt < 200 && !document.querySelector(selector); attempt += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
  return document.querySelector(selector);
}

test('the header, the phone menu and the footer link to the right pages', async t => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'not_authenticated' }), { status: 401 });
  const container = document.getElementById('root');
  const root = createRoot(container);
  t.after(async () => { await act(async () => { root.unmount(); }); globalThis.fetch = original; });
  await act(async () => {
    root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: ['/'] }) })));
  });
  assert.ok(await waitFor('.site-nav__links'), 'the header rendered');
  const hrefs = selector => [...container.querySelectorAll(`${selector} a`)].map(node => node.getAttribute('href'));
  for (const href of ['/#how-it-works', '/pricing', '/#faq', '/auth/sign-in', '/auth/sign-up']) assert.ok(hrefs('.site-nav').includes(href), `the header links to ${href}`);
  for (const href of ['/changelog', '/developers', '/privacy', '/terms', '/trust']) assert.ok(hrefs('.site-footer').includes(href), `the footer links to ${href}`);

  await act(async () => { container.querySelector('.site-nav__menu').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  const sheet = container.querySelector('#site-menu');
  assert.equal(sheet?.getAttribute('role'), 'dialog', 'the phone menu opens as a dialog');
  for (const href of ['/pricing', '/auth/sign-up']) assert.ok(hrefs('#site-menu').includes(href), `the phone menu links to ${href}`);
  assert.equal(document.body.style.overflow, 'hidden', 'the page behind the open menu does not scroll');
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(container.querySelector('#site-menu'), null, 'Escape closes the menu');
  assert.equal(document.body.style.overflow, '', 'closing the menu gives the page its scroll back');
});

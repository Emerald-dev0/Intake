import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { Suspense, act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { routes } from '../src/web/app/routes.tsx';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test('public marketing and pricing CTAs route signed-in visitors to the app', async () => {
  const original = globalThis.fetch;
  const cases = [
    ['/', 200, '.site-nav__actions .site-button--primary', '/app'],
    ['/', 401, '.site-nav__actions .site-button--primary', '/auth/sign-up'],
    ['/pricing', 200, '.pricing-plan-card a.pricing-plan-action', '/app'],
    ['/pricing', 401, '.pricing-plan-card a.pricing-plan-action', '/auth/sign-up'],
  ];
  try {
    for (const [path, status, selector, expectedHref] of cases) {
      globalThis.fetch = async target => {
        assert.equal(target, '/api/me');
        return new Response(JSON.stringify(status === 200 ? { user: { id: 'public-user' } } : { error: 'not_authenticated' }), { status });
      };
      const router = createMemoryRouter(routes, { initialEntries: [path] });
      const root = createRoot(document.getElementById('root'));
      try {
        await act(async () => { root.render(React.createElement(Suspense, { fallback: 'Loading' }, React.createElement(RouterProvider, { router }))); });
        for (let i = 0; i < 40 && document.querySelector(selector)?.getAttribute('href') !== expectedHref; i++) {
          await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        }
        assert.equal(document.querySelector(selector)?.getAttribute('href'), expectedHref, `${path} (${status})`);
        if (path === '/pricing') {
          assert.equal(document.querySelectorAll('main').length, 1);
          assert.equal(document.querySelector('.site-skip')?.getAttribute('href'), '#main');
          assert.ok(document.getElementById('main'));
        }
        if (path === '/') {
          assert.equal(document.querySelectorAll('#main h1').length, 1);
          for (const element of document.querySelectorAll('[aria-labelledby]')) {
            for (const id of element.getAttribute('aria-labelledby').split(/\s+/)) {
              assert.ok(document.getElementById(id), `aria-labelledby target #${id} exists`);
            }
          }
          const ids = [...document.querySelectorAll('[id]')].map(element => element.id);
          assert.equal(new Set(ids).size, ids.length, 'marketing document IDs are unique');
          for (const control of document.querySelectorAll('a[href], button, summary')) {
            const namedBy = control.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
            const name = control.getAttribute('aria-label') || namedBy || control.textContent.trim();
            assert.ok(name, `${control.tagName} has an accessible name`);
          }
        }
      } finally { await act(async () => root.unmount()); router.dispose(); }
    }
  } finally { globalThis.fetch = original; }
});

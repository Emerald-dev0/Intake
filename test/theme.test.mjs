import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, isTheme, isWorkspacePath, persistTheme, resolveTheme, storedTheme, useWorkspaceTheme } from '../src/web/lib/theme.ts';

const dom = new JSDOM('<div id="root"></div><meta name="theme-color" content="#0c0c0b" />', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function resetDom() { window.localStorage.clear(); delete document.documentElement.dataset.theme; }
const click = node => act(async () => { node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
const themeColor = () => document.querySelector('meta[name="theme-color"]').getAttribute('content');

test('theme resolution prefers a saved choice, then the OS, then dark', () => {
  resetDom();
  window.localStorage.setItem('intake-theme', 'light');
  assert.equal(resolveTheme(), 'light');
  assert.equal(storedTheme(), 'light');

  window.localStorage.clear();
  window.matchMedia = () => ({ matches: true });
  assert.equal(resolveTheme(), 'light');

  window.matchMedia = () => ({ matches: false });
  assert.equal(resolveTheme(), 'dark');

  window.localStorage.setItem('intake-theme', 'sepia');
  assert.equal(storedTheme(), null, 'unknown stored values never become a theme');
  assert.equal(isTheme('sepia'), false);
  assert.equal(isTheme('dark'), true);
});

test('applying a theme writes the attribute and the theme-color meta', () => {
  resetDom();
  for (const [theme, color] of [['light', '#f5f0e6'], ['dark', '#0c0c0b']]) {
    applyTheme(theme);
    assert.equal(document.documentElement.dataset.theme, theme);
    assert.equal(themeColor(), color);
  }
});

test('dark mode belongs to the workspace: it applies inside and resets to light when the workspace closes', async (t) => {
  resetDom();
  window.localStorage.setItem('intake-theme', 'dark');
  assert.equal(isWorkspacePath('/app'), true);
  assert.equal(isWorkspacePath('/app/settings/connections'), true);
  assert.equal(isWorkspacePath('/admin'), true);
  for (const path of ['/', '/pricing', '/application', '/apps', '/auth/sign-in']) assert.equal(isWorkspacePath(path), false, path);
  function Workspace() { useWorkspaceTheme(); return null; }
  const root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(React.createElement(Workspace)); });
  assert.equal(document.documentElement.dataset.theme, 'dark', 'the saved theme applies in the workspace');
  await act(async () => { root.unmount(); });
  assert.equal(document.documentElement.dataset.theme, 'light', 'leaving the workspace puts the site back to light');
  assert.equal(window.localStorage.getItem('intake-theme'), 'dark', 'the saved choice is kept for next time');
});

test('the first-paint script in index.html only reads the saved theme on workspace pages', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>(try\{var t='light'.*?)<\/script>/s)?.[1];
  assert.ok(script, 'the theme script starts from light');
  for (const [path, expected] of [['/', 'light'], ['/pricing', 'light'], ['/app', 'dark'], ['/admin/users', 'dark']]) {
    const page = new JSDOM('<meta name="theme-color" content="" />', { url: `http://localhost${path}`, runScripts: 'outside-only' });
    page.window.localStorage.setItem('intake-theme', 'dark');
    page.window.matchMedia = () => ({ matches: false });
    page.window.eval(script);
    assert.equal(page.window.document.documentElement.dataset.theme, expected, path);
  }
});

test('persisting never throws when storage is unavailable', () => {
  const original = window.localStorage.setItem;
  window.localStorage.setItem = () => { throw new Error('denied'); };
  try { persistTheme('dark'); } finally { window.localStorage.setItem = original; }
});

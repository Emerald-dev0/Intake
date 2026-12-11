import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<div id="root"></div>', { url: 'https://intake.test/changelog', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
const { ChangelogPage, ReleaseDetailPage } = await import('../src/web/marketing/Changelog.tsx');
const { ReleaseMarkdown } = await import('../src/web/lib/release-markdown.tsx');
const { SITE_URL } = await import('../src/shared/content/site.ts');

after(() => dom.window.close());

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const meta = name => document.head.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute('content');

const LIVE_RELEASE = {
  slug: 'a-live-release', title: 'A live release', summary: 'Something that shipped yesterday.',
  body: '## What changed\nA live release exists.', categories: ['feature'], releaseDate: '2026-10-28',
  publishedAt: '2026-10-28T09:00:00.000Z', links: [{ label: 'Changelog', url: '/changelog' }], heroImageUrl: null,
};
const release = (slug, title, category, summary) => ({ ...LIVE_RELEASE, slug, title, summary, categories: [category], body: `## What changed\n${summary}` });
const HISTORY = [
  LIVE_RELEASE,
  release('the-response-inbox', 'The inbox, and a number you can trust', 'feature', 'The answers to a hosted form can be read, searched and exported.'),
  release('the-mail-reads', 'The mail reads properly now', 'improvement', 'Every email has the right sender and a plain layout.'),
  release('typeform', 'Typeform is now a creation target', 'feature', 'Describe a form and it is created in Typeform.'),
];

async function mount(t, { path = '/changelog', handler }) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => String(input).startsWith('/api/analytics') ? new Response('', { status: 204 }) : handler(String(input), init);
  const router = createMemoryRouter([
    { path: '/changelog', element: React.createElement(ChangelogPage) },
    { path: '/changelog/:slug', element: React.createElement(ReleaseDetailPage) },
  ], { initialEntries: [path] });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  t.after(async () => { await act(async () => root.unmount()); container.remove(); globalThis.fetch = original; });
  return {
    container,
    text: () => container.textContent ?? '',
    address: () => router.state.location.pathname + router.state.location.search,
  };
}

const index = (t, releases) => mount(t, { handler: path => path === '/api/releases' ? json({ releases, total: releases.length }) : json({ error: 'not found' }, 404) });
const page = (t, value) => mount(t, {
  path: `/changelog/${value.slug}`,
  handler: path => path === `/api/releases/${value.slug}` ? json({ release: value }) : json({ error: 'not found' }, 404),
});

async function search(view, value) {
  const input = view.container.querySelector('#mk-changes-search-input');
  assert.equal(input?.getAttribute('type'), 'search', 'there is a search box');
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('the changelog index lists every published release and links to its permanent page', async t => {
  const view = await index(t, [LIVE_RELEASE]);
  const link = view.container.querySelector('a[href="/changelog/a-live-release"]');
  assert.equal(link?.textContent, 'A live release', 'each release links to its own permanent page');
});

test('the newest release is shown on its own, with the card a pasted link shows', async t => {
  const view = await index(t, [{ ...LIVE_RELEASE, slug: 'the-newest-release', title: 'The newest release', releaseDate: '2026-11-30', publishedAt: '2026-11-30T09:00:00.000Z' }]);
  const hero = view.container.querySelector('.mk-changes-hero');
  assert.match(hero?.textContent ?? '', /The newest release/);
  assert.ok(hero.querySelector('a[href="/changelog/the-newest-release"]'), 'the panel links to the release');
  assert.match(hero.querySelector('.mk-changes-hero__media img')?.getAttribute('src') ?? '', /\/api\/og\/changelog\/the-newest-release/);
});

test('a reader can search the releases, and the search is written into the address', async t => {
  const view = await index(t, HISTORY);
  await search(view, 'inbox');
  assert.match(view.text(), /The inbox, and a number you can trust/, 'the release that mentions it is shown');
  assert.doesNotMatch(view.text(), /Typeform is now a creation target/, 'the rest are filtered out');
  assert.match(view.text(), /\d+ of \d+ releases/, 'the count says what was found');
  assert.equal(view.address(), '/changelog?q=inbox', 'the search can be shared');
});

test('a search that matches nothing says so instead of showing an empty page', async t => {
  const view = await index(t, [LIVE_RELEASE]);
  await search(view, 'xylophone');
  assert.match(view.text(), /Nothing matched/);
  assert.match(view.text(), /Show every release/, 'the reader is offered a way back');
});

test('the kind of release can be filtered, and the filter is in the address too', async t => {
  const view = await index(t, HISTORY);
  const button = [...view.container.querySelectorAll('.mk-changes-filter')].find(node => node.textContent === 'improvement');
  assert.equal(button?.getAttribute('aria-pressed'), 'false');
  await act(async () => { button.click(); });
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.match(view.text(), /The mail reads properly now/);
  assert.doesNotMatch(view.text(), /Typeform is now a creation target/);
  assert.equal(view.address(), '/changelog?c=improvement');
});

test('a release page shows the announcement and carries its own canonical and social metadata', async t => {
  const view = await page(t, LIVE_RELEASE);
  for (const text of [/Something that shipped yesterday/, /What changed/, /October 28, 2026/]) assert.match(view.text(), text);
  assert.equal(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'), `${SITE_URL}/changelog/a-live-release`);
  assert.equal(meta('og:title'), 'A live release · Intake changelog');
  assert.equal(meta('og:url'), `${SITE_URL}/changelog/a-live-release`);
  assert.equal(meta('og:type'), 'article');
  assert.equal(meta('article:published_time'), '2026-10-28T09:00:00.000Z');
  assert.equal(meta('twitter:card'), 'summary_large_image');
  const schema = JSON.parse(document.getElementById('intake-page-schema')?.textContent ?? '{}');
  assert.equal(schema['@type'], 'Article');
  assert.equal(schema.headline, 'A live release');
});

test('a release with a screenshot uses it for the social card', async t => {
  const shot = 'https://intake.test/shots/release.png';
  const view = await page(t, { ...LIVE_RELEASE, heroImageUrl: shot });
  assert.equal(meta('og:image'), shot);
  assert.equal(meta('twitter:image'), shot);
  const image = view.container.querySelector('.mk-release__media img');
  assert.equal(image?.getAttribute('src'), shot);
  assert.equal(image.getAttribute('alt'), 'Screenshot for A live release');
});

test('a release page shows the highlights, who it is for, and a table of contents that reaches each section', async t => {
  const sections = ['What changed', 'Why it matters', 'How to use it', 'What is not there yet'];
  const view = await page(t, {
    ...LIVE_RELEASE,
    audience: 'For teams that already live in Typeform.',
    highlights: ['One sentence in, a question list out.', 'Nothing is created until you approve it.'],
    body: sections.map(heading => `## ${heading}\nSome notes.`).join('\n\n'),
  });
  for (const text of ['One sentence in, a question list out.', 'Nothing is created until you approve it.', 'For teams that already live in Typeform.']) {
    assert.ok(view.text().includes(text), text);
  }
  const contents = view.container.querySelectorAll('.mk-release__contents a');
  assert.equal(contents.length, sections.length);
  const headings = [...view.container.querySelectorAll('.mk-release__body h2')];
  for (const link of contents) {
    const id = link.getAttribute('href')?.slice(1) ?? '';
    assert.ok(id && headings.some(node => node.id === id), `the section "${id}" exists on the page`);
  }
});

test('a missing release is a not-found page, and an unreachable one is reported rather than guessed', async t => {
  const missing = await mount(t, { path: '/changelog/not-a-release', handler: () => json({ error: 'No such release.' }, 404) });
  assert.match(missing.text(), /That release is not here/);
  const down = await mount(t, { path: '/changelog/a-live-release', handler: () => json({ error: 'The changelog is temporarily unavailable.' }, 503) });
  assert.match(down.text(), /could not be loaded/);
  assert.doesNotMatch(down.text(), /A live release exists/);
});

test('the copy button only claims success when the clipboard accepted the link', async t => {
  const view = await page(t, LIVE_RELEASE);
  const button = [...view.container.querySelectorAll('button')].find(entry => entry.textContent === 'Copy link');
  await act(async () => button.click());
  // jsdom has no clipboard here, so the honest answer is a failure, not "copied".
  assert.match(view.text(), /Copying failed/);
  assert.doesNotMatch(view.text(), /Link copied/);
});

test('the release notes renderer refuses to turn an unsafe link into a target', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(ReleaseMarkdown, { body: '## What changed\nA [safe link](/guides) and an [unsafe one](javascript:alert(1)).' })));
  const links = [...container.querySelectorAll('a')];
  assert.deepEqual(links.map(link => link.getAttribute('href')), ['/guides'], 'only the safe link becomes an anchor');
  assert.match(container.textContent, /unsafe one/, 'the unsafe link is still readable as text');
  await act(async () => root.unmount());
});

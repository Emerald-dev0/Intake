import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPageMeta, changelogMeta, createPageShell, fallbackPage, llmsTxt, releaseMeta, robotsTxt, sitemapXml } from '../src/modules/releases/documents.ts';
import type { PublicRelease } from '../src/shared/releases.ts';

const SITE = 'https://intake.example.test';
const release: PublicRelease = {
  slug: 'sheets-sync', title: 'Answers <land> in a sheet', summary: 'New answers are copied to a Google Sheet & kept in order.',
  body: '## What changed\nSheets.', categories: ['feature'], releaseDate: '2026-11-02', publishedAt: '2026-11-02T10:00:00.000Z',
  links: [], heroImageUrl: null, highlights: [], audience: null,
};
const shell = `<!doctype html><html><head>
    <title>Intake</title>
    <meta name="description" content="Home" />
    <meta property="og:title" content="Home" />
    <meta property="og:image" content="${SITE}/og.png" />
  </head><body><div id="root"></div></body></html>`;

test('a release page carries its own title, description, card and canonical address, escaped', () => {
  const html = applyPageMeta(shell, releaseMeta(SITE, release));
  assert.match(html, /<title>Answers &lt;land&gt; in a sheet · Intake changelog<\/title>/);
  assert.match(html, /<meta name="description" content="New answers are copied to a Google Sheet &amp; kept in order\." \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/intake\.example\.test\/api\/og\/changelog\/sheets-sync" \/>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/intake\.example\.test\/changelog\/sheets-sync" \/>/);
  assert.match(html, /article:published_time" content="2026-11-02"/);
  assert.equal(html.match(/<title>/g)?.length, 1, 'the existing title is replaced, not duplicated');
  assert.match(html, /<div id="root"><\/div>/, 'the app still boots from the same page');
});

test('structured data cannot close its own script tag', () => {
  const html = applyPageMeta(shell, releaseMeta(SITE, { ...release, title: '</script><script>alert(1)</script>' }));
  assert.equal(html.includes('</script><script>alert(1)'), false);
});

test('the changelog page lists every release in its structured data', () => {
  const html = applyPageMeta(shell, changelogMeta(SITE, [release]));
  assert.match(html, /"url":"https:\/\/intake\.example\.test\/changelog\/sheets-sync"/);
});

test('the fallback page still works as a link preview', () => {
  const html = fallbackPage(releaseMeta(SITE, release));
  assert.match(html, /<meta property="og:title"/);
  assert.match(html, /<a href="https:\/\/intake\.example\.test\/changelog\/sheets-sync">/);
});

test('sitemap, llms.txt and robots.txt include published releases and keep private areas out', () => {
  assert.match(sitemapXml(SITE, [release]), /<loc>https:\/\/intake\.example\.test\/changelog\/sheets-sync<\/loc>/);
  assert.match(llmsTxt(SITE, [release]), /changelog\/sheets-sync \(Answers <land> in a sheet\)/);
  const robots = robotsTxt(SITE);
  for (const path of ['/app', '/admin', '/auth', '/api']) assert.ok(robots.includes(`Disallow: ${path}\n`));
  assert.ok(robots.includes(`Sitemap: ${SITE}/sitemap.xml`));
  const llms = llmsTxt(SITE, []);
  assert.match(llms, /Typeforms can be created and imported, but not edited yet/, 'the split is stated honestly');
  assert.match(llms, /SurveyMonkey, Google Sheets, Jira and n8n are planned, not live/);
  assert.match(llms, /accounts:read, forms:read, forms:write and offline/);
  for (const text of [sitemapXml(SITE, [release]), llmsTxt(SITE, [release]), robotsTxt(SITE)]) assert.equal(text.includes('\u2014'), false);
});

test('the page shell is cached, and a failed fetch falls back to the last good copy', async () => {
  let calls = 0;
  let fail = false;
  let clock = 0;
  const fetchImpl = (async () => {
    calls += 1;
    if (fail) throw new Error('offline');
    return new Response(shell, { status: 200 });
  }) as unknown as typeof fetch;
  const load = createPageShell({ siteUrl: SITE, fetchImpl, ttlMs: 1_000, now: () => clock });
  assert.equal(await load(), shell);
  assert.equal(await load(), shell);
  assert.equal(calls, 1);
  clock = 5_000;
  fail = true;
  assert.equal(await load(), shell);
  assert.equal(calls, 2);
});

test('the page shell refuses a reply that is too big or not a page', async () => {
  const reply = (body: string) => (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
  assert.equal(await createPageShell({ siteUrl: SITE, fetchImpl: reply('x'.repeat(300_000) + '</head>') })(), null);
  assert.equal(await createPageShell({ siteUrl: SITE, fetchImpl: reply('{"not":"html"}') })(), null);
});

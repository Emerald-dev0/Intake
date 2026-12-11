import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import express from 'express';
import { createMemoryReleaseStore } from '../src/modules/releases/memory-store.ts';
import { createPublicReleaseRouter } from '../src/modules/releases/public-routes.ts';
import type { ReleaseRecord, ReleaseStore } from '../src/modules/releases/contracts.ts';

const SITE = 'https://intake.example.test';
const SHELL = '<!doctype html><html><head><title>Intake</title></head><body><div id="root"></div></body></html>';
const servers: Server[] = [];
after(() => { for (const server of servers) server.close(); });

function record(slug: string, status: ReleaseRecord['status']): ReleaseRecord {
  const at = new Date('2026-11-02T10:00:00.000Z');
  return {
    id: `release-${slug}`, slug, title: `Title of ${slug}`, summary: `Summary of ${slug}`, body: '## What changed\nIt shipped.',
    categories: ['feature'], status, releaseDate: '2026-11-02', links: [], heroImageUrl: null, shareText: null, highlights: [],
    audience: null, authorUserId: null, authorName: null, authorEmail: null, approvedByUserId: null, approvedAt: null,
    publishedAt: status === 'published' ? at : null, publishedByUserId: null, createdAt: at, updatedAt: at,
  };
}

async function start(options: { store?: ReleaseStore; shell?: string | null } = {}): Promise<string> {
  const app = express();
  app.use(createPublicReleaseRouter({
    store: options.store ?? createMemoryReleaseStore([record('sheets-sync', 'published'), record('secret-draft', 'draft')]),
    siteUrl: SITE,
    pageShell: async () => (options.shell === undefined ? SHELL : options.shell),
  }));
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('a published release page is the site shell with that release filled in', async () => {
  const base = await start();
  const response = await fetch(`${base}/api/pages/changelog/sheets-sync`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  const html = await response.text();
  assert.match(html, /<title>Title of sheets-sync · Intake changelog<\/title>/);
  assert.match(html, /og:image" content="https:\/\/intake\.example\.test\/api\/og\/changelog\/sheets-sync"/);
  assert.match(html, /<div id="root"><\/div>/, 'the app still boots for a person');
});

test('a draft or a made-up slug is a 404 page that still boots the app, and leaks nothing', async () => {
  const base = await start();
  for (const slug of ['secret-draft', 'no-such-release', '..%2Fetc']) {
    const response = await fetch(`${base}/api/pages/changelog/${slug}`);
    assert.equal(response.status, 404, slug);
    const html = await response.text();
    assert.doesNotMatch(html, /Title of secret-draft/);
    assert.match(html, /<div id="root"><\/div>/);
  }
});

test('the changelog page, sitemap and llms.txt list only published releases', async () => {
  const base = await start();
  const index = await (await fetch(`${base}/api/pages/changelog`)).text();
  assert.match(index, /changelog\/sheets-sync/);
  const sitemap = await fetch(`${base}/api/site/sitemap.xml`);
  assert.match(sitemap.headers.get('content-type') ?? '', /xml/);
  const sitemapText = await sitemap.text();
  assert.match(sitemapText, /changelog\/sheets-sync/);
  const llms = await (await fetch(`${base}/api/site/llms.txt`)).text();
  for (const text of [index, sitemapText, llms]) assert.doesNotMatch(text, /secret-draft/);
  assert.match(await (await fetch(`${base}/api/site/robots.txt`)).text(), /Sitemap: https:\/\/intake\.example\.test\/sitemap\.xml/);
});

test('when the site shell cannot be fetched, a plain page with the preview tags is served', async () => {
  const base = await start({ shell: null });
  const html = await (await fetch(`${base}/api/pages/changelog/sheets-sync`)).text();
  assert.match(html, /<h1>Title of sheets-sync · Intake changelog<\/h1>/);
  assert.match(html, /og:title/);
});

test('when the database is down, the release page still answers instead of failing', async () => {
  const broken = createMemoryReleaseStore();
  broken.getPublishedBySlug = async () => { throw new Error('database unavailable'); };
  broken.listPublished = async () => { throw new Error('database unavailable'); };
  const base = await start({ store: broken });
  assert.equal((await fetch(`${base}/api/pages/changelog/sheets-sync`)).status, 200);
  assert.equal((await fetch(`${base}/api/site/sitemap.xml`)).status, 503);
});

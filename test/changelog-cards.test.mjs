import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { inflateSync } from 'node:zlib';
import express from 'express';
import { createChangelogCardRouter } from '../src/modules/og/routes.ts';
import { renderChangelogCard, renderChangelogIndexCard, formatReleaseDate } from '../src/modules/og/changelog-card.ts';

const openServers = [];
after(() => { for (const server of openServers) server.close(); });

async function serveCards(listPublished) {
  const app = express();
  app.use(createChangelogCardRouter({ listPublished }));
  const server = createServer(app);
  openServers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return path => fetch(`http://127.0.0.1:${server.address().port}${path}`);
}

const RELEASE = {
  slug: 'the-response-inbox',
  title: 'The inbox, and a number you can trust',
  summary: 'The answers to a hosted form can now be read, searched and exported, with a count that comes from the database rather than from the page.',
  releaseDate: '2026-10-29',
  categories: ['feature'],
};

/** The width and height out of the IHDR chunk, after checking the PNG signature. */
function pngSize(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'the PNG signature');
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}
const CARD_SIZE = { width: 1200, height: 630 };

/** The colours in an RGB PNG (one filter byte per scanline), read back from the file as a browser would. */
function decodePng(buffer) {
  const { width, height } = pngSize(buffer);
  const parts = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') parts.push(buffer.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const colors = new Set();
  const stride = width * 3;
  for (let y = 0; y < height; y += 1) {
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < width; x += 1) {
      colors.add(row.subarray(x * 3, x * 3 + 3).toString('hex'));
    }
  }
  return { width, height, colors };
}

test('release and index cards are real PNGs the size a link preview expects, even with long text', () => {
  const png = renderChangelogCard(RELEASE);
  assert.ok(png.length > 1000, 'the card has some weight to it');
  assert.deepEqual(pngSize(png), CARD_SIZE);
  assert.ok(png.includes(Buffer.from('IEND', 'ascii')), 'the image ends where it should');
  assert.deepEqual(pngSize(renderChangelogIndexCard([RELEASE])), CARD_SIZE);
  assert.deepEqual(pngSize(renderChangelogCard({
    ...RELEASE,
    title: 'A release with a title that runs on for a while so the card has to decide what to do with it',
    summary: 'A summary that also runs on, and on, so the card has to shorten it and say that it has.',
  })), CARD_SIZE);
});

test('the card is drawn, not left blank', () => {
  const { colors } = decodePng(renderChangelogCard(RELEASE));
  for (const [color, role] of [['ff5a1f', 'accent'], ['f2efe6', 'panel'], ['0b0c0b', 'background']]) assert.ok(colors.has(color), `the ${role} colour is in the card`);
});

test('a release date reads as a date a person would write', () => {
  assert.equal(formatReleaseDate('2026-10-29'), '29 OCTOBER 2026');
  assert.equal(formatReleaseDate('not-a-date'), 'not-a-date');
});

test('the card route answers with the card for a release and for the index', async () => {
  const get = await serveCards(async () => [RELEASE]);
  for (const path of ['/api/og/changelog/the-response-inbox', '/api/og/changelog']) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /image\/png/);
    assert.deepEqual(pngSize(Buffer.from(await response.arrayBuffer())), CARD_SIZE);
  }
});

test('the card route refuses a release that does not exist, and a slug that is not a slug', async () => {
  const get = await serveCards(async () => []);
  assert.equal((await get('/api/og/changelog/no-such-release')).status, 404);
  assert.equal((await get('/api/og/changelog/..%2Fetc%2Fpasswd')).status, 404);
});

test('the card still works when the changelog cannot be reached', async () => {
  const get = await serveCards(async () => { throw new Error('the database is cold'); });
  // A link preview never breaks: the general card is served, cached only briefly.
  const card = await get('/api/og/changelog/the-response-inbox');
  assert.equal(card.status, 200);
  assert.match(card.headers.get('content-type') ?? '', /image\/png/);
  assert.equal(card.headers.get('cache-control'), 'public, max-age=60');
});

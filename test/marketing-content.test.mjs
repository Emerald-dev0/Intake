import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the built homepage carries no unfinished-work or vendor wording', async () => {
  const html = await readFile('dist/index.html', 'utf8');
  for (const phrase of [/not available yet/i, /coming soon/i, /not implemented/i, /display-only/i, /illustrative/i, /AI-powered/i, /AI credits/i, /AI-assisted/i, /natural[- ]language/i, /control layer/i, /priority processing/i]) {
    assert.doesNotMatch(html, phrase, `the public homepage must not say: ${phrase}`);
  }
});

test('the homepage metadata names both creation targets, so a link preview does too', async () => {
  const html = await readFile('dist/index.html', 'utf8');
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    assert.match(html, new RegExp(`<meta ${tag} content="[^"]*Google Forms or Typeform[^"]*"`), tag);
  }
});

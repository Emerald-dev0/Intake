import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { DEFAULT_SITE_URL, describeSiteUrlProblem, isNonPublicHost, normalizeSiteUrl } from '../src/shared/site-url.ts';

test('one origin is validated, not guessed: only an exact https origin is accepted', () => {
  for (const [input, expected] of [
    [undefined, DEFAULT_SITE_URL], ['', DEFAULT_SITE_URL], ['   ', DEFAULT_SITE_URL],
    ['https://intake.example.com', 'https://intake.example.com'],
    ['https://intake.example.com/', 'https://intake.example.com'],
    ['https://intake-six-blue.vercel.app', 'https://intake-six-blue.vercel.app'],
  ]) assert.equal(normalizeSiteUrl(input), expected, String(input));

  for (const invalid of [
    'intake.example.com',
    'https://intake.example.com/app',
    'https://intake.example.com/?a=1',
    'https://intake.example.com/#x',
    'https://user:pass@intake.example.com',
    'http://intake.example.com',
    'https://INTAKE.example.com',
  ]) {
    assert.throws(() => normalizeSiteUrl(invalid), /VITE_SITE_URL/, `${invalid} must be rejected`);
  }

  // Errors name the variable but never echo the value into build logs.
  assert.throws(() => normalizeSiteUrl('https://secret-value.example.com/app'), error => /VITE_SITE_URL/.test(error.message) && !/secret-value/.test(error.message));

  assert.equal(describeSiteUrlProblem(undefined), null);
  assert.match(describeSiteUrlProblem('http://insecure.example.com'), /VITE_SITE_URL/);
  assert.deepEqual(['http://localhost:5173', 'https://example.com', 'https://intake.example.com'].map(isNonPublicHost), [true, true, false]);
});

test('VITE_SITE_URL drives the built canonical and Open Graph addresses', async () => {
  const outDir = 'dist-site-url-test';
  try {
    execFileSync('./node_modules/.bin/vite', ['build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
      env: { ...process.env, VITE_SITE_URL: 'https://intake.example.test' },
      stdio: 'pipe',
    });
    const home = await readFile(`${outDir}/index.html`, 'utf8');
    assert.match(home, /<link rel="canonical" href="https:\/\/intake\.example\.test\/" \/>/);
    assert.match(home, /<meta property="og:url" content="https:\/\/intake\.example\.test\/" \/>/);
    assert.match(home, /<meta property="og:image" content="https:\/\/intake\.example\.test\/og\.png" \/>/);
    assert.doesNotMatch(home, /intake-six-blue\.vercel\.app/, 'the configured origin replaces the default everywhere');
    assert.doesNotMatch(home, /%SITE_URL%/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('a malformed VITE_SITE_URL fails the build instead of shipping wrong metadata', () => {
  assert.throws(() => execFileSync('./node_modules/.bin/vite', ['build', '--outDir', 'dist-site-url-bad', '--logLevel', 'error'], {
    env: { ...process.env, VITE_SITE_URL: 'https://intake.example.test/app' },
    stdio: 'pipe',
  }));
});

test('the default build keeps the documented origin, so an unconfigured deployment is still honest', async () => {
  const home = await readFile('dist/index.html', 'utf8');
  assert.ok(home.includes(`<link rel="canonical" href="${DEFAULT_SITE_URL}/" />`));
});

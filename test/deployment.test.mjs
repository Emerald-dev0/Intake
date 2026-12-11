import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { preview } from 'vite';
import { createServer } from 'node:http';

test('install-script approval is restricted to the pinned esbuild package version', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  assert.deepEqual(manifest.allowScripts, { 'esbuild@0.28.2': true });
  assert.equal(lock.packages['node_modules/esbuild'].version, '0.28.2');
  assert.equal(lock.packages['node_modules/esbuild'].hasInstallScript, true);
});

test('every route has one job, and the order keeps the API and private pages ahead of the site', async () => {
  const config = JSON.parse(await readFile('vercel.json', 'utf8'));
  assert.equal(config.outputDirectory, 'dist');
  assert.equal(config.rewrites, undefined, 'use the low-level route pipeline without mixing Vercel routing modes');
  const routes = config.routes;
  const at = predicate => routes.findIndex(predicate);
  const header = at(rule => rule.continue && rule.headers?.['X-Content-Type-Options'] === 'nosniff');
  const api = at(rule => rule.src?.startsWith('/api'));
  const privatePages = at(rule => rule.headers?.['X-Robots-Tag'] === 'noindex, nofollow');
  const changelog = at(rule => rule.dest === '${BACKEND_URL}/api/pages/changelog');
  const release = at(rule => rule.dest === '${BACKEND_URL}/api/pages/changelog/$1');
  const siteFiles = at(rule => rule.dest === '${BACKEND_URL}/api/site/$1');
  const filesystem = at(rule => rule.handle === 'filesystem');
  const fallback = at(rule => rule.dest === '/index.html' && !rule.headers);
  assert.deepEqual([header, api, privatePages, changelog, release, siteFiles, filesystem, fallback], [0, 1, 2, 3, 4, 5, 6, 7]);

  for (const index of [api, changelog, release, siteFiles]) assert.deepEqual(routes[index].env, ['BACKEND_URL']);
  assert.equal(routes[api].headers['Cache-Control'], 'no-store');
  assert.equal(routes[privatePages].dest, '/index.html');
  assert.equal(routes[privatePages].headers['X-Frame-Options'], 'DENY');
  assert.equal(routes[header].headers['Content-Security-Policy'], 'frame-ancestors *');

  const matches = (index, path) => new RegExp(`^${routes[index].src}$`).test(path);
  for (const path of ['/app', '/app/forms', '/admin', '/auth/sign-in']) {
    assert.ok(matches(privatePages, path), `${path} is private`);
    assert.ok(!matches(header, path), `${path} must not be framable`);
  }
  for (const path of ['/', '/pricing', '/trust', '/forms/demo/sign-up']) {
    assert.ok(matches(header, path), `${path} is public and framable`);
    assert.ok(!matches(privatePages, path));
  }
  assert.ok(matches(changelog, '/changelog') && matches(changelog, '/changelog/'));
  assert.ok(matches(release, '/changelog/sheets-sync'));
  assert.ok(!matches(release, '/changelog/..%2Fetc'), 'only real slugs reach the API');
  for (const file of ['robots.txt', 'sitemap.xml', 'llms.txt']) assert.ok(matches(siteFiles, `/${file}`));
});

test('production Vite output serves direct and repeated document requests; API proxy preserves methods, queries and cookies', async () => {
  const backend = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Set-Cookie', 'probe=value; Path=/; HttpOnly; SameSite=Lax');
    res.end(JSON.stringify({ path: req.url, method: req.method, cookie: req.headers.cookie }));
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  const server = await preview({ preview: { port: 0, proxy: { '^/api(?:/|$)': { target: `http://127.0.0.1:${backend.address().port}` } } } });
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  try {
    for (const path of ['/', '/pricing', '/auth/sign-in', '/auth/sign-up', '/app', '/app/connections', '/app/account', '/admin', '/admin/users/owner-id']) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const res = await fetch(base + path);
        assert.equal(res.status, 200, path);
        assert.match(await res.text(), /<div id="root"><\/div>/);
      }
    }
    for (const path of ['/api/providers', '/api/auth/get-session', '/api/providers/google/callback?code=test&state=test']) {
      const res = await fetch(base + path, { method: 'POST', headers: { cookie: 'probe=value' } });
      assert.deepEqual(await res.json(), { path, method: 'POST', cookie: 'probe=value' });
      assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    }
  } finally {
    await new Promise(resolve => server.httpServer.close(resolve));
    await new Promise(resolve => backend.close(resolve));
  }
});

test('the production browser bundle contains no model client, model key name or Google Forms API client', async () => {
  const assets = (await readdir('dist/assets')).filter(file => file.endsWith('.js'));
  assert.ok(assets.length > 0, 'build the frontend before this test');
  for (const asset of assets) {
    const body = await readFile(`dist/assets/${asset}`, 'utf8');
    // BETTER_AUTH_SECRET is absent from this list: Better Auth's client bundle names it in a generic env getter.
    for (const secretBoundary of ['api.openai.com', 'OPENAI_API_KEY', 'api.groq.com', 'GROQ_API_KEY', 'GOOGLE_CLIENT_SECRET', 'forms.googleapis.com', 'GOOGLE_OAUTH_CLIENT_SECRET']) {
      assert.equal(body.includes(secretBoundary), false, `${asset} bundled ${secretBoundary}`);
    }
  }
});

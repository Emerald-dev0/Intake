import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';

async function unusedPort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('Render is API-only and fails closed when Neon is unavailable', async () => {
  const port = await unusedPort();
  const child = spawn(process.execPath, ['src/server/index.ts'], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: 'postgresql://invalid:invalid@127.0.0.1:1/intake?connect_timeout=1',
      BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
      BETTER_AUTH_URL: `http://localhost:${port}`,
      GROQ_API_KEY: '', // prove an absent model credential cannot bypass session checks
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    let timer;
    await Promise.race([
      new Promise((resolve, reject) => {
        const poll = setInterval(() => {
          if (output.includes(`Intake listening on ${port}`)) { clearInterval(poll); resolve(); }
          if (child.exitCode !== null) { clearInterval(poll); reject(new Error(`Server exited: ${output}`)); }
        }, 50);
        child.once('exit', () => clearInterval(poll));
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 15000); }),
    ]);
    clearTimeout(timer);
    const get = route => fetch(`http://127.0.0.1:${port}${route}`, { redirect: 'manual' });
    const post = (route, body, type = 'application/json', headers = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST', headers: { 'content-type': type, ...headers }, body, redirect: 'manual',
    });
    const sameOrigin = { origin: `http://localhost:${port}` };
    for (const route of ['/', '/auth/sign-in', '/auth/sign-up', '/app', '/app/connections', '/app/account']) {
      assert.equal((await get(route)).status, 404, `${route} belongs to Vercel, not Render`);
    }
    const health = await get('/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(['cache-control', 'x-content-type-options', 'x-frame-options'].map(name => health.headers.get(name)), ['no-store', 'nosniff', 'DENY']);
    assert.match(health.headers.get('x-request-id'), /^req_/);
    // Liveness stays 200 with the database down; the deep probe reports it without leaking details.
    const deep = await get('/api/health?deep=1');
    assert.equal(deep.status, 503);
    assert.deepEqual(await deep.json(), { ok: false, database: 'unavailable' });
    assert.equal((await get('/api/me')).status, 503);
    const providers = await get('/api/providers');
    assert.equal(providers.status, 503);
    assert.equal((await providers.text()).includes('access_token'), false);
    // Form creation authenticates before it reads a body or touches a provider, so with no session store it fails closed.
    const forms = await get('/api/forms');
    assert.equal(forms.status, 503);
    const formsBody = await forms.json();
    assert.equal(formsBody.code, 'storage_unavailable');
    assert.match(formsBody.requestId, /^req_/);
    assert.equal(forms.headers.get('x-request-id'), formsBody.requestId);
    const create = await post('/api/forms', JSON.stringify({ provider: 'google', specification: { title: 'T', questions: [{ id: 'q', type: 'short_text', title: 'Q' }] } }), 'application/json', sameOrigin);
    assert.equal(create.status, 503);
    const createText = await create.text();
    assert.equal(createText.includes('access_token'), false);
    assert.equal(createText.includes('forms.googleapis.com'), false, 'no provider was contacted');
    const interpret = await post('/api/forms/interpret', JSON.stringify({ provider: 'google', request: 'Register a participant' }), 'application/json', sameOrigin);
    assert.equal(interpret.status, 503, 'session lookup fails closed before model access');
    assert.equal((await interpret.json()).code, 'storage_unavailable');
    assert.match(output, /Form creation: google and typeform enabled/);
    assert.match(output, /Form interpretation: not configured/);
    const connect = await post('/api/providers/google/connect');
    assert.equal(connect.status, 503);
    assert.equal(connect.headers.get('location'), null);
    const callback = await get('/api/providers/google/callback?code=super-secret-code&state=abc');
    assert.equal(callback.status, 503);
    assert.equal((await callback.text()).includes('super-secret-code'), false);
    for (const [body, type, status] of [
      [JSON.stringify({ email: 'a@example.test', password: 'x'.repeat(70_000) }), 'application/json', 413],
      ['{', 'application/json', 400],
      ['credentials', 'text/plain', 415],
    ]) assert.equal((await post('/api/auth/sign-in/email', body, type)).status, status, `sign-in with ${type} ${body.slice(0, 10)}`);
    // Failed Better Auth and parser requests must not terminate the entire server process.
    assert.equal((await get('/api/auth/ok')).status, 500);
    assert.equal((await get('/api/health')).status, 200);
    assert.equal((await get('/unknown')).status, 404);
  } finally {
    child.kill('SIGTERM');
  }
});

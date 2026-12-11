import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import express from 'express';
import { readGoogleSignInConfig, googleSocialProviders, publicSignInConfig, ACCOUNT_LINKING_POLICY } from '../src/modules/auth/google.ts';
import { createSignInRouter } from '../src/modules/auth/routes.ts';
import { isProviderConfigured, providerDefinition } from '../src/modules/providers/registry.ts';

const SIGN_IN_ENV = { GOOGLE_CLIENT_ID: 'signin-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'signin-secret-value' };
const FORMS_ENV = { GOOGLE_OAUTH_CLIENT_ID: 'forms-client.apps.googleusercontent.com', GOOGLE_OAUTH_CLIENT_SECRET: 'forms-secret-value' };

test('google sign-in is unconfigured, half configured, or fully configured, never faked', () => {
  assert.equal(readGoogleSignInConfig({}), null);
  assert.equal(readGoogleSignInConfig({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '   ' }), null);
  assert.equal(googleSocialProviders({}), undefined);
  // Half-configured, placeholder or copied values are operator errors, not a silently disabled button.
  for (const [env, message] of [
    [{ GOOGLE_CLIENT_ID: SIGN_IN_ENV.GOOGLE_CLIENT_ID }, /both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/],
    [{ GOOGLE_CLIENT_SECRET: SIGN_IN_ENV.GOOGLE_CLIENT_SECRET }, /both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/],
    [{ GOOGLE_CLIENT_ID: 'YOUR_GOOGLE_CLIENT_ID', GOOGLE_CLIENT_SECRET: 'placeholder-secret' }, /placeholder/],
    [{ GOOGLE_CLIENT_ID: 'same', GOOGLE_CLIENT_SECRET: 'same' }, /not a copy of the client id/],
  ]) assert.throws(() => readGoogleSignInConfig(env), message);
  assert.deepEqual(readGoogleSignInConfig(SIGN_IN_ENV), { clientId: SIGN_IN_ENV.GOOGLE_CLIENT_ID, clientSecret: SIGN_IN_ENV.GOOGLE_CLIENT_SECRET });
  assert.deepEqual(googleSocialProviders(SIGN_IN_ENV), { google: { clientId: SIGN_IN_ENV.GOOGLE_CLIENT_ID, clientSecret: SIGN_IN_ENV.GOOGLE_CLIENT_SECRET } });
});

test('sign-in credentials and Google Forms credentials never cross', () => {
  assert.equal(readGoogleSignInConfig(FORMS_ENV), null);
  assert.deepEqual(publicSignInConfig(FORMS_ENV), { providers: { google: false } });
  assert.deepEqual(publicSignInConfig(SIGN_IN_ENV), { providers: { google: true } });
  assert.deepEqual(publicSignInConfig({ ...SIGN_IN_ENV, ...FORMS_ENV }), { providers: { google: true } });
  const formsProvider = providerDefinition('google', FORMS_ENV);
  assert.equal(formsProvider.clientIdEnv, 'GOOGLE_OAUTH_CLIENT_ID');
  assert.equal(formsProvider.clientSecretEnv, 'GOOGLE_OAUTH_CLIENT_SECRET');
  assert.equal(isProviderConfigured(formsProvider, SIGN_IN_ENV), false, 'sign-in credentials must not configure the Forms connection');
  const fragment = googleSocialProviders(SIGN_IN_ENV);
  assert.deepEqual(Object.keys(fragment.google).sort(), ['clientId', 'clientSecret']);
  assert.equal(JSON.stringify(fragment).includes('forms.body'), false);
});

test('account linking never silently merges an unverified password account', () => {
  const { enabled, trustedProviders, allowDifferentEmails, requireLocalEmailVerified } = ACCOUNT_LINKING_POLICY;
  assert.deepEqual({ enabled, trustedProviders, allowDifferentEmails, requireLocalEmailVerified }, { enabled: true, trustedProviders: ['google'], allowDifferentEmails: false, requireLocalEmailVerified: true });
});

test('Better Auth is wired for Google sign-in only when credentials exist, and keeps hardened session settings', async () => {
  const origin = 'https://intake.example.test';
  const previous = { ...process.env };
  process.env.BETTER_AUTH_SECRET = 'test-secret-value-that-is-at-least-32-characters';
  process.env.BETTER_AUTH_URL = origin;
  process.env.DATABASE_URL = 'postgresql://user:pass@127.0.0.1:5432/intake';
  process.env.NODE_ENV = 'test';
  Object.assign(process.env, SIGN_IN_ENV, FORMS_ENV);
  delete process.env.MICROSOFT_OAUTH_CLIENT_ID;
  delete process.env.MICROSOFT_OAUTH_CLIENT_SECRET;
  try {
    const { auth, googleSignInEnabled } = await import('../src/modules/auth/auth.ts');
    assert.equal(googleSignInEnabled, true);
    const options = auth.options;
    assert.equal(options.socialProviders.google.clientId, SIGN_IN_ENV.GOOGLE_CLIENT_ID, 'social sign-in must not read GOOGLE_OAUTH_CLIENT_ID');
    assert.equal(options.socialProviders.google.clientSecret, SIGN_IN_ENV.GOOGLE_CLIENT_SECRET);
    assert.equal(options.socialProviders.google.scope, undefined, 'Google sign-in must not request extra scopes');
    assert.deepEqual(options.account.accountLinking, ACCOUNT_LINKING_POLICY);
    assert.deepEqual(options.trustedOrigins, [origin], 'trusted origins stay restricted to the configured origin');
    assert.equal(options.emailAndPassword.enabled, true, 'email/password keeps working');
    assert.equal(options.rateLimit.enabled, true);
    assert.equal(options.baseURL, origin);
    assert.equal(isProviderConfigured(providerDefinition('google', process.env), process.env), true);
  } finally {
    process.env = previous;
  }
});

test('a server without Google sign-in credentials registers no social provider at all', async () => {
  const origin = 'https://intake.example.test';
  const authModule = new URL('../src/modules/auth/auth.ts', import.meta.url).href;
  const script = `import { auth, googleSignInEnabled } from '${authModule}';
console.log(JSON.stringify({ googleSignInEnabled, socialProviders: auth.options.socialProviders ?? null }));`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/intake',
      BETTER_AUTH_SECRET: 'test-secret-value-that-is-at-least-32-characters',
      BETTER_AUTH_URL: origin,
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  const code = await new Promise(resolve => child.once('exit', resolve));
  assert.equal(code, 0, errors || output);
  const parsed = JSON.parse(output.trim().split('\n').pop());
  assert.equal(parsed.googleSignInEnabled, false);
  assert.ok(!parsed.socialProviders || Object.keys(parsed.socialProviders).length === 0, 'no provider may be advertised without credentials');
});

test('the public sign-in config endpoint exposes booleans and nothing else', async () => {
  const app = express();
  app.use('/api/sign-in', createSignInRouter({ env: { ...SIGN_IN_ENV, GOOGLE_OAUTH_CLIENT_ID: FORMS_ENV.GOOGLE_OAUTH_CLIENT_ID } }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/sign-in/config`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body, { providers: { google: true } });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const raw = JSON.stringify(body);
    for (const secret of [...Object.values(SIGN_IN_ENV), ...Object.values(FORMS_ENV), 'redirect', 'scope', 'client_id']) {
      assert.equal(raw.includes(secret), false, `sign-in config leaked ${secret}`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

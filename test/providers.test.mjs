import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { createTokenCipher, credentialAad } from '../src/modules/providers/crypto.ts';
import { createMemoryStore } from '../src/modules/providers/memory-store.ts';
import { buildAuthorizationUrl, createPkce, redact } from '../src/modules/providers/oauth.ts';
import { FORBIDDEN_SCOPE_MARKERS, providerDefinition, supportedProviders } from '../src/modules/providers/registry.ts';
import { createProviderRouter } from '../src/modules/providers/routes.ts';
import { createProviderService, optionalCapabilities, scopesForCapability, SHEETS_SCOPE } from '../src/modules/providers/service.ts';
import { FORMS_RESPONSES_READONLY_SCOPE } from '../src/modules/forms/providers/google/adapter.ts';
import { parseProviderList, resultMessage, RESULT_CODES } from '../src/shared/connections.ts';

const SECRET = 'test-secret-must-be-at-least-32-characters';
const ORIGIN = 'http://localhost:5173';
const FORMS_BODY = 'https://www.googleapis.com/auth/forms.body';
const GOOGLE_SCOPE = `openid email ${FORMS_BODY}`;
const BASE_SCOPES = ['openid', 'email', FORMS_BODY];
const RESPONSES_SCOPE = 'https://www.googleapis.com/auth/forms.responses.readonly';
const SHEETS_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ACCESS = 'ACCESS_TOKEN_SHOULD_NOT_LEAK';
const REFRESH = 'REFRESH_TOKEN_SHOULD_NOT_LEAK';
const TYPEFORM_ENV = { TYPEFORM_OAUTH_CLIENT_ID: 'test-typeform-client-id', TYPEFORM_OAUTH_CLIENT_SECRET: 'test-typeform-client-secret' };
const TYPEFORM_SCOPE = 'accounts:read forms:read forms:write offline';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };

function env(overrides = {}) {
  return {
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_SECRET: SECRET,
    GOOGLE_OAUTH_CLIENT_ID: 'test-google-client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-client-secret',
    MICROSOFT_OAUTH_CLIENT_ID: '11111111-1111-1111-1111-111111111111',
    MICROSOFT_OAUTH_CLIENT_SECRET: 'test-microsoft-client-secret',
    ...overrides,
  };
}

const cipher = () => createTokenCipher({ authSecret: SECRET });
const decrypt = (ciphertext, kind, provider = 'google') => cipher().decrypt(ciphertext, credentialAad('user-a', provider, kind));
const tokens = (scope, extra = {}) => ({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600, token_type: 'Bearer', scope, ...extra });
const location = response => new URL(response.headers.get('location'), ORIGIN);
const resultOf = response => location(response).searchParams.get('result');
const json = { headers: { accept: 'application/json' } };

function signIdToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${header}.${body}`;
  return `${data}.${createSign('RSA-SHA256').update(data).sign(privateKey).toString('base64url')}`;
}

function microsoftToken(nonce) {
  return signIdToken({
    iss: 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
    aud: '11111111-1111-1111-1111-111111111111',
    tid: '9188040d-6c67-4c5b-b112-36a304b66dad',
    oid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    name: 'Ada Microsoft',
    preferred_username: 'ada@outlook.com',
    nonce,
    exp: Math.floor(Date.now() / 1000) + 600,
    nbf: Math.floor(Date.now() / 1000) - 10,
  });
}

async function boot(options = {}) {
  const users = {
    current: { id: 'user-a', email: 'a@intake.test', name: 'Ada' },
    identity: 'google-sub',
    pendingMicrosoftToken: '',
    store: createMemoryStore(),
  };
  const calls = {
    token: 0,
    refresh: 0,
    revoke: 0,
    refreshMode: 'ok',
    tokenBodies: [],
    // Tests change this between calls: Google does not always issue a refresh token.
    tokenResponse: {
      access_token: ACCESS,
      refresh_token: REFRESH,
      expires_in: options.accessTokenExpiresIn ?? 3600,
      token_type: 'Bearer',
      ...('scope' in options ? { scope: options.scope } : { scope: GOOGLE_SCOPE }),
    },
  };
  const http = {
    async postForm(url, body) {
      const params = new URLSearchParams(body.toString());
      calls.tokenBodies.push({ url: String(url), params: Object.fromEntries(params) });
      if (String(url).endsWith('/revoke')) {
        calls.revoke += 1;
        return { status: 200, json: {} };
      }
      calls.token += 1;
      if (params.get('grant_type') === 'refresh_token') {
        calls.refresh += 1;
        if (calls.refreshMode === 'invalid_grant') return { status: 400, json: { error: 'invalid_grant' } };
        return { status: 200, json: { access_token: 'REFRESHED_ACCESS_TOKEN', expires_in: 3600, token_type: 'Bearer', scope: GOOGLE_SCOPE } };
      }
      if (options.tokenStatus) return { status: options.tokenStatus, json: { error: options.tokenError || 'server_error' } };
      if (String(url).includes('login.microsoftonline.com')) {
        return { status: 200, json: { access_token: 'MS_ACCESS_SHOULD_NOT_LEAK', refresh_token: 'MS_REFRESH_SHOULD_NOT_LEAK', expires_in: 3600, token_type: 'Bearer', scope: 'openid profile email offline_access', id_token: users.pendingMicrosoftToken } };
      }
      return { status: 200, json: { ...calls.tokenResponse } };
    },
    async getJson(url, headers = {}) {
      if (String(url).includes('/discovery/')) return { status: 200, json: { keys: [jwk] } };
      assert.match(headers.authorization || '', /^Bearer /);
      // Typeform's documented GET /me is { alias, email, language } with no `id`; requiring one
      // once turned a successful token exchange into exchange_failed.
      if (String(url) === 'https://api.typeform.com/me') return { status: 200, json: { alias: 'Ada Typeform', email: 'ada@typeform.test', language: 'en' } };
      return { status: 200, json: { sub: users.identity, email: 'ada@gmail.com', email_verified: true, name: 'Ada Lovelace' } };
    },
  };
  const runtime = options.env || env();
  const service = createProviderService({ store: users.store, http, cipher: cipher(), env: runtime, now: options.now });
  const app = express();
  app.use('/api/providers', createProviderRouter({ service, env: runtime, abuseLimiter: options.abuseLimiter, getSession: async () => users.current }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    app: `http://127.0.0.1:${server.address().port}`,
    calls,
    users,
    service,
    stored: (provider = 'google') => users.store.getConnection('user-a', provider),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

async function withWorld(options, fn) {
  const world = await boot(options);
  try { await fn(world); } finally { await world.close(); }
}

/** POST to an authorization start path; returns the response and the provider URL it redirects to. */
async function begin(base, path) {
  const response = await fetch(`${base}${path}`, { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN } });
  return { response, url: new URL(response.headers.get('location')) };
}

/** Finish an authorization with the code the provider would hand back. */
async function finish(base, provider, url, code = `code-${provider}`) {
  const callback = await fetch(`${base}/api/providers/${provider}/callback?${new URLSearchParams({ code, state: url.searchParams.get('state') })}`, { redirect: 'manual' });
  return location(callback);
}

async function connect(base, provider, users) {
  const { url } = await begin(base, `/api/providers/${provider}/connect`);
  if (provider === 'microsoft' && users) users.pendingMicrosoftToken = microsoftToken(url.searchParams.get('nonce'));
  return (await finish(base, provider, url)).searchParams.get('result');
}

/** Run the extend flow for a capability with the given token response. */
async function extend(world, capability, tokenResponse, returnTo) {
  if (tokenResponse) world.calls.tokenResponse = tokenResponse;
  const query = returnTo ? `&return_to=${encodeURIComponent(returnTo)}` : '';
  const { response, url } = await begin(world.app, `/api/providers/google/extend?capability=${capability}${query}`);
  return { response, url, done: await finish(world.app, 'google', url) };
}

const requestedScopes = url => url.searchParams.get('scope').split(/\s+/).filter(Boolean);
const listProviders = async app => parseProviderList(await (await fetch(app + '/api/providers', json)).json());

test('provider scopes stay limited to identity and the forms access that actually exists', () => {
  const runtime = env();
  for (const provider of supportedProviders(runtime)) {
    const blob = provider.scopes.join(' ').toLowerCase();
    for (const marker of FORBIDDEN_SCOPE_MARKERS) assert.equal(blob.includes(marker), false, `${provider.id} requested ${marker}`);
  }
  // drive.file is the one deliberate exception: the narrow per-file Drive scope, only for sheets.
  for (const [capability, scopes] of Object.entries(optionalCapabilities())) {
    for (const scope of scopes) {
      if (scope === SHEETS_DRIVE_FILE_SCOPE) {
        assert.equal(capability, 'sheets', 'the per-file Drive scope belongs to one capability');
        continue;
      }
      for (const marker of FORBIDDEN_SCOPE_MARKERS) {
        assert.equal(scope.toLowerCase().includes(marker), false, `the ${capability} capability requested ${marker}`);
      }
    }
  }
  assert.deepEqual(providerDefinition('google', runtime).requiredScopes, [FORMS_BODY]);
  assert.equal(providerDefinition('google', runtime).requiredScopes.some(scope => /drive|spreadsheets/.test(scope)), false);
  assert.deepEqual(providerDefinition('microsoft', runtime).scopes, ['openid', 'profile', 'email', 'offline_access']);
  assert.equal(providerDefinition('google', runtime).formsApi, 'supported');
  assert.equal(providerDefinition('microsoft', runtime).formsApi, 'unsupported');
  assert.equal(providerDefinition('microsoft', { ...runtime, MICROSOFT_OAUTH_TENANT: 'not a tenant' }).configurationError != null, true);
});

test('capability names map to exactly one narrow scope each, and nothing else maps', () => {
  // The insights gate checks for this same responses scope; they must match.
  assert.deepEqual(scopesForCapability('responses'), [FORMS_RESPONSES_READONLY_SCOPE]);
  assert.deepEqual(scopesForCapability('sheets'), [SHEETS_DRIVE_FILE_SCOPE]);
  assert.deepEqual(SHEETS_SCOPE, SHEETS_DRIVE_FILE_SCOPE);
  for (const rejected of ['', undefined, 'spreadsheets', 'drive', 'drive.readonly', 'sheets.readonly']) {
    assert.deepEqual(scopesForCapability(rejected), null, `${rejected} must not be a capability name`);
  }
  const url = buildAuthorizationUrl({
    endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    clientId: 'client-id',
    redirectUri: 'https://intake.test/api/providers/google/callback',
    state: 'state',
    codeChallenge: 'challenge',
    scopes: scopesForCapability('spreadsheets') ?? [],
  });
  assert.equal(url.includes('spreadsheets'), false);
});

test('authorization URLs carry PKCE and never the client secret', () => {
  const { verifier, challenge } = createPkce();
  assert.notEqual(verifier, challenge);
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'));
  const url = new URL(buildAuthorizationUrl({
    endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    clientId: 'test-google-client-id',
    redirectUri: `${ORIGIN}/api/providers/google/callback`,
    scopes: providerDefinition('google', env()).scopes,
    state: 'state-value',
    nonce: 'nonce-value',
    codeChallenge: challenge,
    extraParams: { access_type: 'offline' },
  }));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/api/providers/google/callback`);
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.equal(url.toString().includes(verifier), false);
});

test('credential encryption is bound to the owning user', () => {
  const box = cipher();
  const payload = box.encrypt(ACCESS, credentialAad('user-a', 'google', 'access'));
  assert.equal(payload.includes(ACCESS), false);
  assert.equal(box.decrypt(payload, credentialAad('user-a', 'google', 'access')), ACCESS);
  assert.throws(() => box.decrypt(payload, credentialAad('user-b', 'google', 'access')));
  assert.throws(() => box.decrypt(payload, credentialAad('user-a', 'google', 'refresh')));
});

test('logs redact tokens, codes, and database URLs', () => {
  const redacted = redact('failed access_token=abc refresh_token=def code=ghi client_secret=jkl postgresql://user:pass@host/db eyJhbGciOi.eyJzdWIiOi.signature');
  assert.equal(redacted.includes('abc'), false);
  assert.equal(redacted.includes('pass@host'), false);
  assert.match(redacted, /\[redacted/);
});

test('the connection schema ties grants to the Intake user and stores ciphertext only', async () => {
  const sql = await readFile(new URL('../db/migrations/001_provider_connections.sql', import.meta.url), 'utf8');
  assert.match(sql, /user_id text NOT NULL REFERENCES "user"\(id\) ON DELETE CASCADE/);
  assert.match(sql, /UNIQUE \(user_id, provider\)/);
  assert.match(sql, /access_token_ciphertext/);
  assert.match(sql, /refresh_token_ciphertext/);
  assert.doesNotMatch(sql, /access_token text/);
  assert.doesNotMatch(sql, /refresh_token text/);
  assert.match(sql, /provider IN \('google', 'microsoft'\)/);
});

test('public connection responses cannot carry credentials', () => withWorld({}, async ({ app, calls, stored }) => {
  const { url } = await begin(app, '/api/providers/google/connect');
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.ok(url.searchParams.get('nonce'));
  const callback = await fetch(`${app}/api/providers/google/callback?${new URLSearchParams({ code: 'AUTH_CODE_SHOULD_NOT_LEAK', state: url.searchParams.get('state') })}`, { redirect: 'manual' });
  assert.equal(resultOf(callback), 'connected');
  assert.equal(callback.headers.get('location').includes('AUTH_CODE_SHOULD_NOT_LEAK'), false);
  assert.equal(callback.headers.get('referrer-policy'), 'no-referrer');
  const body = await (await fetch(app + '/api/providers?userId=user-b', json)).text();
  for (const secret of [ACCESS, REFRESH, 'ciphertext', 'test-google-client-secret']) assert.equal(body.includes(secret), false, secret);
  const parsed = parseProviderList(JSON.parse(body));
  assert.equal(parsed.find(provider => provider.id === 'google').status, 'connected');
  assert.equal(parsed.find(provider => provider.id === 'google').accountEmail, 'ada@gmail.com');
  assert.equal(parsed.some(provider => provider.id === 'microsoft'), false, 'Microsoft is not offered as a connection');
  assert.equal(calls.token, 1);
  const saved = await stored();
  assert.equal(saved.accessTokenCiphertext.includes(ACCESS), false);
  assert.equal(decrypt(saved.refreshTokenCiphertext, 'refresh'), REFRESH);
  assert.equal(decrypt(saved.accessTokenCiphertext, 'access'), ACCESS);
}));

test('a different Intake user cannot see or disconnect someone else’s connection', () => withWorld({}, async ({ app, users, service, stored }) => {
  assert.equal(await connect(app, 'google'), 'connected');
  users.current = { id: 'user-b', email: 'b@intake.test', name: 'Bea' };
  const parsed = await listProviders(app);
  assert.equal(parsed.find(provider => provider.id === 'google').status, 'not_connected');
  assert.equal(JSON.stringify(parsed).includes('ada@gmail.com'), false);
  const removed = await fetch(app + '/api/providers/google/disconnect', { method: 'POST', headers: { accept: 'application/json', origin: ORIGIN } });
  assert.equal((await removed.json()).revocation, 'not_attempted');
  assert.equal((await stored()).externalAccountEmail, 'ada@gmail.com');
  assert.equal((await service.getAuthorizedConnection('user-b', 'google')).reason, 'not_connected');
  const owned = await service.getAuthorizedConnection('user-a', 'google');
  assert.equal(owned.ok, true);
  assert.equal(owned.accessToken, ACCESS);
  assert.equal(owned.userId, 'user-a');
}));

test('cancelled, denied, and invalid callbacks do not persist a connection', () => withWorld({}, async ({ app, calls, stored }) => {
  const callback = query => fetch(`${app}/api/providers/${query}`, { redirect: 'manual' });
  assert.equal(resultOf(await callback('google/callback?error=access_denied&error_subcode=cancel&state=nope')), 'invalid_state');
  assert.equal(resultOf(await callback('microsoft/callback?error=access_denied')), 'invalid_callback');
  const { url } = await begin(app, '/api/providers/google/connect');
  const state = url.searchParams.get('state');
  assert.equal(resultOf(await callback(`google/callback?${new URLSearchParams({ error: 'access_denied', error_subcode: 'cancel', state })}`)), 'cancelled');
  const invalid = await callback('google/callback?code=stolen&state=not-ours');
  assert.equal(resultOf(invalid), 'invalid_state');
  assert.equal(invalid.headers.get('location').includes('stolen'), false);
  assert.equal(calls.token, 0);
  assert.equal(await stored(), null);
  assert.match(resultMessage('cancelled', 'google').text, /Nothing was connected/);
  assert.match(resultMessage('connected', 'google').text, /No form was created/);
  assert.match(resultMessage('connected', 'microsoft').text, /No form was created/);
}));

test('expired state, a mismatched session, and a different external account are rejected', async () => {
  let clock = new Date('2026-09-28T12:00:00Z');
  await withWorld({ now: () => clock }, async ({ app, calls, users, stored }) => {
    const callback = (code, state) => fetch(`${app}/api/providers/google/callback?code=${code}&state=${state}`, { redirect: 'manual' });
    const first = (await begin(app, '/api/providers/google/connect')).url.searchParams.get('state');
    clock = new Date('2026-09-28T12:11:00Z');
    assert.equal(resultOf(await callback('late', first)), 'expired_state');
    assert.equal(calls.token, 0);

    clock = new Date('2026-09-28T13:00:00Z');
    const stolenState = (await begin(app, '/api/providers/google/connect')).url.searchParams.get('state');
    users.current = { id: 'user-b', email: 'b@intake.test', name: 'Bea' };
    assert.equal(resultOf(await callback('stolen', stolenState)), 'invalid_state');
    users.current = { id: 'user-a', email: 'a@intake.test', name: 'Ada' };
    assert.equal(resultOf(await callback('stolen', stolenState)), 'invalid_state', 'a used state cannot be replayed');
    assert.equal(calls.token, 0);

    assert.equal(await connect(app, 'google'), 'connected');
    users.identity = 'other-google-sub';
    assert.equal(await connect(app, 'google'), 'connection_conflict');
    assert.equal((await stored()).externalAccountId, 'google-sub');
  });
});

test('disconnect removes the grant, revokes Google, and does not claim Microsoft revocation', () => withWorld({}, async ({ app, calls, users, stored }) => {
  const disconnect = async provider => (await fetch(`${app}/api/providers/${provider}/disconnect`, { method: 'POST', headers: { accept: 'application/json', origin: ORIGIN } })).json();
  assert.equal(await connect(app, 'google'), 'connected');
  assert.equal((await disconnect('google')).revocation, 'revoked');
  assert.equal(calls.revoke, 1);
  assert.equal(await stored(), null);

  assert.equal(await connect(app, 'microsoft', users), 'connected');
  assert.equal((await disconnect('microsoft')).revocation, 'unsupported');
  assert.equal(calls.revoke, 1);
  assert.equal(await stored('microsoft'), null);
  const body = await (await fetch(app + '/api/providers', json)).text();
  assert.equal(body.includes('MS_ACCESS_SHOULD_NOT_LEAK'), false);
  assert.equal(body.includes('MS_REFRESH_SHOULD_NOT_LEAK'), false);
}));

test('missing configuration, insufficient scope, and a failed exchange do not create a connection', async () => {
  await withWorld({ env: env({ GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '' }) }, async ({ app }) => {
    const start = await fetch(app + '/api/providers/google/connect', { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN } });
    assert.equal(resultOf(start), 'not_configured');
    assert.equal(start.headers.get('location').includes('accounts.google.com'), false);
    assert.equal((await listProviders(app)).find(provider => provider.id === 'google').configured, false);
  });
  await withWorld({ scope: 'openid email' }, async ({ app, calls, stored }) => {
    assert.equal(await connect(app, 'google'), 'insufficient_permissions');
    assert.equal(calls.revoke, 1);
    assert.equal(await stored(), null);
  });
  await withWorld({ tokenStatus: 400, tokenError: 'invalid_grant' }, async ({ app, stored }) => {
    assert.equal(await connect(app, 'google'), 'expired_code');
    assert.equal(await stored(), null);
  });
});

test('expired grants refresh, and a rejected refresh cannot be used again', () => withWorld({}, async ({ service, users, calls, stored }) => {
  const box = cipher();
  const past = new Date('2026-09-28T11:00:00Z');
  const write = () => users.store.saveConnection({
    id: 'connection-1',
    userId: 'user-a',
    provider: 'google',
    status: 'connected',
    externalAccountId: 'google-sub',
    externalAccountEmail: 'ada@gmail.com',
    externalAccountLabel: 'Ada',
    scopes: BASE_SCOPES,
    accessTokenCiphertext: box.encrypt('old-access', credentialAad('user-a', 'google', 'access')),
    accessTokenExpiresAt: past,
    refreshTokenCiphertext: box.encrypt(REFRESH, credentialAad('user-a', 'google', 'refresh')),
    lastAuthorizedAt: past,
    lastRefreshedAt: null,
  });
  await write();
  const [refreshed, concurrent] = await Promise.all([
    service.getAuthorizedConnection('user-a', 'google'),
    service.getAuthorizedConnection('user-a', 'google'),
  ]);
  assert.equal(refreshed.ok, true);
  assert.equal(concurrent.ok, true);
  assert.equal(refreshed.accessToken, 'REFRESHED_ACCESS_TOKEN');
  assert.equal(calls.refresh, 1, 'concurrent requests in one process share one token refresh');
  assert.equal((await service.getAuthorizedConnection('user-b', 'google')).ok, false);
  calls.refreshMode = 'invalid_grant';
  await write();
  assert.equal((await service.getAuthorizedConnection('user-a', 'google')).reason, 'reauthorization_required');
  const after = await stored();
  assert.equal(after.accessTokenCiphertext, null);
  assert.equal(after.refreshTokenCiphertext, null);
}));

test('OAuth start is storage-rate-limited before state is issued', () => withWorld({
  abuseLimiter: {
    async consume(scope) {
      return scope.endsWith('.user')
        ? { allowed: false, retryAfterSeconds: 19, limit: 1, remaining: 0 }
        : { allowed: true, retryAfterSeconds: 19, limit: 10, remaining: 9 };
    },
  },
}, async ({ app, users }) => {
  const response = await fetch(app + '/api/providers/google/connect', { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN, accept: 'application/json' } });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '19');
  assert.equal((await response.json()).result, 'rate_limited');
  assert.equal((await users.store.listConnections('user-a')).length, 0);
}));

test('unauthenticated and cross-site requests fail closed', () => withWorld({}, async ({ app, users }) => {
  const signedIn = users.current;
  users.current = null;
  assert.equal((await fetch(app + '/api/providers', { ...json, redirect: 'manual' })).status, 401);
  const callback = await fetch(app + '/api/providers/google/callback?code=secret-code&state=abc', { redirect: 'manual' });
  assert.equal(callback.headers.get('location').includes('secret-code'), false);
  assert.match(callback.headers.get('location'), /\/auth\/sign-in/);
  users.current = signedIn;
  const forged = await fetch(app + '/api/providers/google/connect', { method: 'POST', redirect: 'manual', headers: { origin: 'https://evil.example' } });
  assert.equal(forged.status, 403);
  assert.equal(forged.headers.get('location'), null);
}));

test('client parsing ignores credential fields', () => {
  const parsed = parseProviderList({
    providers: [{
      id: 'google', name: 'Google Forms', accountName: 'Google', description: 'Connect', configured: true, setupEnv: [],
      status: 'connected', accountEmail: 'ada@gmail.com', accountLabel: 'Ada', scopes: ['openid'], scopeLabels: ['Confirm'],
      connectedAt: null, canRefresh: true, revocation: 'supported', formsApi: 'supported', formsNote: 'Not creating forms.',
      permissionLinks: [{ label: 'Google', href: 'https://myaccount.google.com/permissions' }, { label: 'Bad', href: 'javascript:alert(1)' }],
      accessToken: ACCESS, refreshToken: REFRESH,
    }],
  });
  assert.equal(JSON.stringify(parsed).includes(ACCESS), false);
  assert.equal(parsed[0].permissionLinks.length, 1);
  assert.equal(parseProviderList({ providers: [{ id: 'dropbox' }] }), null);
  for (const code of RESULT_CODES) assert.equal(typeof resultMessage(code, 'google').text, 'string');
});

test('provider routes do not return an authorized access token', async () => {
  const source = await readFile(new URL('../src/modules/providers/routes.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /getAuthorizedConnection/);
  assert.doesNotMatch(source, /res\.json\([\s\S]*accessToken/);
});

test('Typeform uses the documented OAuth 2.0 flow: offline scope, no PKCE or nonce, no verifier', () => withWorld({ env: env(TYPEFORM_ENV), scope: TYPEFORM_SCOPE }, async world => {
  const { url } = await begin(world.app, '/api/providers/typeform/connect');
  assert.equal(`${url.origin}${url.pathname}`, 'https://api.typeform.com/oauth/authorize');
  assert.equal(url.searchParams.get('scope'), TYPEFORM_SCOPE, 'offline is what makes a refresh token possible');
  assert.equal(url.searchParams.has('code_challenge'), false, 'Typeform documents no PKCE on its authorize endpoint');
  assert.equal(url.searchParams.has('code_challenge_method'), false);
  assert.equal(url.searchParams.has('nonce'), false, 'Typeform is not OIDC and would not echo a nonce');
  assert.equal(url.toString().includes('client_secret'), false);

  assert.equal((await finish(world.app, 'typeform', url)).searchParams.get('result'), 'connected');
  assert.equal(world.calls.tokenBodies.at(-1).params.code_verifier, undefined, 'a verifier without a challenge would be rejected');
  const [connection] = (await world.service.list('user-a')).filter(entry => entry.id === 'typeform');
  assert.deepEqual(connection.scopes, ['accounts:read', 'forms:read', 'forms:write', 'offline']);
  assert.equal(connection.accountEmail, 'ada@typeform.test');
  assert.equal(connection.canRefresh, true);
  assert.equal((await world.stored('typeform')).externalAccountId, 'ada@typeform.test', 'the documented /me shape has no id, so email is the stable fallback');
}));

test('Typeform token lifetimes: a week is honoured, a decade falls back to minutes', async () => {
  // Typeform's default lifetime is one week. Treating it as minutes refreshed on nearly every
  // request, spent the 2 req/s budget and rotated the refresh token until concurrent refreshes
  // invalidated each other and forced a reconnect.
  const cases = [
    [604_800, minutes => minutes > 167 * 60 && minutes <= 168 * 60, 'a seven-day token is stored seven days out'],
    [10 * 365 * 24 * 60 * 60, minutes => minutes <= 5.1, 'a decade-long lifetime falls back to minutes'],
  ];
  for (const [expiresIn, ok, message] of cases) {
    await withWorld({ env: env(TYPEFORM_ENV), scope: TYPEFORM_SCOPE, accessTokenExpiresIn: expiresIn }, async world => {
      assert.equal(await connect(world.app, 'typeform'), 'connected');
      const minutes = ((await world.stored('typeform')).accessTokenExpiresAt.getTime() - Date.now()) / 60_000;
      assert.ok(ok(minutes), `${message}, got ${minutes.toFixed(1)}m`);
      assert.equal((await world.service.getAuthorizedConnection('user-a', 'typeform')).ok, true);
      if (expiresIn === 604_800) assert.equal(world.calls.refresh, 0, 'a token with six days left must not be refreshed');
    });
  }
});

test('a token response without a scope field still connects using the requested scopes', () => withWorld({ env: env(TYPEFORM_ENV), scope: null }, async world => {
  // Typeform's token response has no scope field; "no scope echoed" must not mean "no permission".
  assert.equal(await connect(world.app, 'typeform'), 'connected');
  const [connection] = (await world.service.list('user-a')).filter(entry => entry.id === 'typeform');
  assert.deepEqual(connection.scopes, ['accounts:read', 'forms:read', 'forms:write', 'offline']);
}));

test('an incremental grant keeps the refresh token when Google issues none, and replaces it when Google issues one', async () => {
  // Google does not always return a refresh token. Losing the stored one would expire the connection in an hour.
  const cases = [
    [{ access_token: 'SECOND_ACCESS_TOKEN', expires_in: 3600, token_type: 'Bearer', scope: `${GOOGLE_SCOPE} ${RESPONSES_SCOPE}` }, REFRESH, 'SECOND_ACCESS_TOKEN'],
    [tokens(`${GOOGLE_SCOPE} ${RESPONSES_SCOPE}`, { refresh_token: 'ROTATED_REFRESH_TOKEN' }), 'ROTATED_REFRESH_TOKEN', ACCESS],
  ];
  for (const [response, refresh, access] of cases) {
    await withWorld({}, async world => {
      assert.equal(await connect(world.app, 'google'), 'connected');
      assert.equal((await extend(world, 'responses', response)).done.searchParams.get('result'), 'connected');
      const after = await world.stored();
      assert.equal(decrypt(after.refreshTokenCiphertext, 'refresh'), refresh, 'refresh token after the grant');
      assert.equal(decrypt(after.accessTokenCiphertext, 'access'), access);
    });
  }
});

test('an incremental grant adds the new permission, keeps the old ones, and never duplicates', async () => {
  // Providers may repeat a scope, or echo only the newly requested one.
  for (const scope of [`${GOOGLE_SCOPE} ${RESPONSES_SCOPE} ${RESPONSES_SCOPE}`, RESPONSES_SCOPE]) {
    await withWorld({}, async world => {
      assert.equal(await connect(world.app, 'google'), 'connected');
      assert.equal((await extend(world, 'responses', tokens(scope))).done.searchParams.get('result'), 'connected', scope);
      assert.deepEqual((await world.stored()).scopes, [...BASE_SCOPES, RESPONSES_SCOPE], scope);
    });
  }
});

test('the spreadsheet permission is granted on its own and the existing grant survives it', () => withWorld({}, async world => {
  const capabilities = async () => (await listProviders(world.app)).find(provider => provider.id === 'google').capabilities;
  assert.equal(await connect(world.app, 'google'), 'connected');
  assert.deepEqual(await capabilities(), [], 'connecting grants no optional capability');
  const before = await world.stored();
  const { url, done } = await extend(world, 'sheets', { access_token: 'SHEETS_ACCESS_TOKEN', expires_in: 3600, token_type: 'Bearer', scope: `${GOOGLE_SCOPE} ${SHEETS_DRIVE_FILE_SCOPE}` });
  assert.ok(requestedScopes(url).includes(SHEETS_DRIVE_FILE_SCOPE), 'the per-file Drive scope is asked for');
  assert.ok(requestedScopes(url).includes(FORMS_BODY), 'and the permission already granted is repeated, as Google requires');
  assert.equal(done.searchParams.get('result'), 'connected');
  const after = await world.stored();
  assert.deepEqual(after.scopes, [...BASE_SCOPES, SHEETS_DRIVE_FILE_SCOPE]);
  assert.equal(decrypt(after.refreshTokenCiphertext, 'refresh'), REFRESH, 'the refresh token from the first connection is kept');
  assert.equal(before.refreshTokenCiphertext, after.refreshTokenCiphertext);
  assert.deepEqual(await capabilities(), ['sheets'], 'sheets does not imply response reading');

  await extend(world, 'responses', tokens(`${GOOGLE_SCOPE} ${SHEETS_DRIVE_FILE_SCOPE} ${RESPONSES_SCOPE}`));
  assert.deepEqual((await capabilities()).sort(), ['responses', 'sheets']);
}));

test('a permission the provider did not grant is not recorded as granted', () => withWorld({}, async world => {
  const { url, done } = await extend(world, 'responses', tokens(GOOGLE_SCOPE));
  assert.ok(requestedScopes(url).includes(RESPONSES_SCOPE));
  assert.equal(done.searchParams.get('result'), 'connected');
  assert.equal((await world.stored()).scopes.includes(RESPONSES_SCOPE), false, 'a requested-but-not-granted permission is not stored');
}));

test('a refused incremental grant leaves the stored permissions and the refresh token alone', () => withWorld({}, async world => {
  assert.equal(await connect(world.app, 'google'), 'connected');
  const before = await world.stored();
  const { url } = await begin(world.app, '/api/providers/google/extend?capability=responses');
  const refused = await fetch(`${world.app}/api/providers/google/callback?${new URLSearchParams({ error: 'access_denied', state: url.searchParams.get('state') })}`, { redirect: 'manual' });
  assert.equal(resultOf(refused), 'denied');
  const after = await world.stored();
  assert.deepEqual(after.scopes, before.scopes, 'a refused grant does not change what was granted');
  assert.equal(after.refreshTokenCiphertext, before.refreshTokenCiphertext);
}));

test('connect asks only for the forms scope; extend asks for the named permission and nothing is stored before Google answers', () => withWorld({}, async world => {
  const connectScopes = requestedScopes((await begin(world.app, '/api/providers/google/connect')).url);
  assert.equal(connectScopes.includes(RESPONSES_SCOPE), false, 'response reading is never requested when connecting');
  assert.ok(connectScopes.includes(FORMS_BODY));
  const { response, url } = await begin(world.app, '/api/providers/google/extend?capability=responses');
  assert.equal(response.status, 303);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.ok(requestedScopes(url).includes(RESPONSES_SCOPE), 'the responses permission is asked for');
  assert.ok(requestedScopes(url).includes(FORMS_BODY), 'the forms permission is still asked for');
  assert.equal(await world.stored(), null);
}));

test('the extend endpoint refuses a permission Intake does not offer', () => withWorld({}, async world => {
  for (const capability of ['spreadsheets', 'drive', 'drive.readonly', 'sheets.readonly', '']) {
    const response = await fetch(`${world.app}/api/providers/google/extend?capability=${encodeURIComponent(capability)}`, { method: 'POST', redirect: 'manual', headers: { origin: ORIGIN } });
    assert.equal(response.status, 400, `capability ${capability} must not be requestable`);
    assert.equal((await response.json()).error, 'unknown_capability');
  }
}));

test('extend returns to an on-site path only, and off-site targets fall back to connections', () => withWorld({}, async world => {
  const cases = [
    ['responses', '/app/library?insights=form-1&grant=responses', '/app/library', { insights: 'form-1', grant: 'responses' }],
    ['sheets', '/app/library?sheets=form-1&grant=sheets', '/app/library', { sheets: 'form-1', grant: 'sheets' }],
    ['responses', '/app/connections', '/app/connections', {}],
    ['responses', 'https://evil.example/steal', '/app/connections', {}],
    ['responses', '//evil.example/steal', '/app/connections', {}],
  ];
  for (const [capability, target, pathname, params] of cases) {
    const { response, done } = await extend(world, capability, tokens(`${GOOGLE_SCOPE} ${capability === 'sheets' ? SHEETS_DRIVE_FILE_SCOPE : RESPONSES_SCOPE}`), target);
    assert.equal(response.status, 303, target);
    assert.equal(done.searchParams.get('result'), 'connected', target);
    assert.equal(done.pathname, pathname, target);
    for (const [key, value] of Object.entries(params)) assert.equal(done.searchParams.get(key), value, `${target} ${key}`);
  }
}));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createAdminRouter, parseAdminEmails } from '../src/modules/admin/routes.ts';

const env = { ADMIN_EMAILS: 'owner@example.com, OPS@intake.example' };

function createStore(calls = []) {
  return {
    async getIdentity(id) {
      calls.push(['identity', id]);
      if (id === 'owner-id') return { id, name: 'Intake Owner', email: 'OWNER@example.com', emailVerified: true };
      if (id === 'regular-id') return { id, name: 'Regular User', email: 'regular@example.com', emailVerified: true };
      return null;
    },
    async getOverview(bounds) { calls.push(['overview', bounds.range]); return { range: bounds.range, users: { total: 4 } }; },
    async listUsers(input) { calls.push(['users', input]); return { items: [], page: input.page, pageSize: input.limit, total: 0, totalPages: 0 }; },
    async getUserDetail(id) { calls.push(['detail', id]); return null; },
    async listAi(input) { calls.push(['ai', input]); return { items: [], page: input.page, pageSize: input.limit, total: 0, totalPages: 0, available: false, reason: 'no table', trackingSince: null, summary: null }; },
    getCredits() { calls.push(['credits']); return { available: false, reason: 'no ledger', summary: null, items: [] }; },
    async listForms(input) { calls.push(['forms', input]); return { items: [], page: input.page, pageSize: input.limit, total: 0, totalPages: 0, available: true, reason: null }; },
    async getProviders() { calls.push(['providers']); return { generatedAt: new Date(), google: {}, microsoft: {}, ai: {} }; },
    async getSystem() { calls.push(['system']); return { generatedAt: new Date() }; },
    async listActivity(input) { calls.push(['activity', input]); return { items: [], page: input.page, pageSize: input.limit, total: 0, totalPages: 0, sources: {} }; },
    async listErrors(input) { calls.push(['errors', input]); return { items: [], page: input.page, pageSize: input.limit, total: 0, totalPages: 0, sources: {}, resolutionTrackingAvailable: false }; },
  };
}

async function withApi({ store = createStore(), session = cookieSession, rateLimiter } = {}, run) {
  const app = express();
  const limiter = rateLimiter ?? { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) };
  app.use('/api/admin', createAdminRouter({ store, getSession: session, rateLimiter: limiter, env }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const get = (path, sid) => fetch(`${base}${path}`, sid ? { headers: { cookie: `sid=${sid}` } } : {});
  try { await run({ base, get }); } finally { await new Promise(resolve => server.close(resolve)); }
}
const DENIED = { error: 'Administrator access requires a verified allowlisted account.' };

function cookieSession(req) {
  const cookie = req.headers.cookie ?? '';
  if (cookie.includes('sid=owner')) return { id: 'owner-id', email: 'attacker-supplied-email@example.com', name: 'Client Name' };
  if (cookie.includes('sid=regular')) return { id: 'regular-id', email: 'owner@example.com', name: 'Spoofed Owner' };
  return null;
}

test('admin identity allowlist is exact, case-insensitive, and rejects wildcard entries', () => {
  assert.deepEqual([...parseAdminEmails(' OWNER@example.com,*,@intake.example,ops@intake.example,')], ['owner@example.com', 'ops@intake.example']);
  assert.deepEqual([...parseAdminEmails(undefined)], []);
});

test('unauthenticated and client-forged admin state receive 401 before admin data is accessed', async () => {
  const calls = [];
  await withApi({ store: createStore(calls) }, async ({ get }) => {
    const response = await get('/users?isAdmin=true&userId=owner-id');
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.equal((await get('/users/another-user?admin=1')).status, 401, 'detail routes too');
    assert.deepEqual(calls, []);
  });
});

test('a signed-in non-admin cannot authorize itself with a forged email, query, or JSON body', async () => {
  const calls = [];
  await withApi({ store: createStore(calls) }, async ({ base }) => {
    const response = await fetch(`${base}/overview?isAdmin=true&email=owner%40example.com`, {
      method: 'POST',
      headers: { cookie: 'sid=regular', 'content-type': 'application/json' },
      body: JSON.stringify({ isAdmin: true, email: 'owner@example.com', userId: 'owner-id' }),
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), DENIED);
    assert.deepEqual(calls, [['identity', 'regular-id']]);
  });
});

test('authorized admin is decided from the server-loaded Better Auth identity; endpoints verify it independently', async () => {
  const calls = [];
  await withApi({ store: createStore(calls) }, async ({ get }) => {
    const access = await get('/access?isAdmin=false', 'owner');
    assert.equal(access.status, 200);
    assert.deepEqual(await access.json(), { admin: { id: 'owner-id', name: 'Intake Owner', email: 'OWNER@example.com' }, readOnly: true });

    const result = await get('/overview?range=30d', 'owner');
    assert.equal(result.status, 200);
    assert.equal((await result.json()).range, '30d');
    assert.ok(calls.filter(call => call[0] === 'identity').length >= 2, 'every endpoint resolves the session and allowlist again');
    assert.ok(calls.some(call => call[0] === 'overview' && call[1] === '30d'));
    assert.ok(calls.every(call => call[0] !== 'users'), 'forged query state never enabled user access');
  });
});

test('an allowlisted but unverified Better Auth email cannot claim administrator access', async () => {
  const calls = [];
  const store = createStore(calls);
  store.getIdentity = async id => {
    calls.push(['identity', id]);
    return { id, name: 'Unverified Owner', email: 'owner@example.com', emailVerified: false };
  };
  await withApi({ store }, async ({ get }) => {
    const response = await get('/access', 'owner');
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), DENIED);
    assert.deepEqual(calls, [['identity', 'owner-id']]);
  });
});

test('an expired or logged-out admin session loses access on the next request', async () => {
  let active = true;
  await withApi({ session: async () => active ? { id: 'owner-id', email: 'owner@example.com', name: 'Owner' } : null }, async ({ get }) => {
    assert.equal((await get('/access')).status, 200);
    active = false;
    assert.equal((await get('/users')).status, 401);
  });
});

test('admin searches are bounded, server-side and rate-limited independently from user limits', async () => {
  const calls = [];
  const rateLimiter = { consume: async (scope, subject, rule) => {
    calls.push(['limit', scope, subject, rule.limit]);
    return { allowed: scope !== 'admin.search', retryAfterSeconds: 13 };
  } };
  await withApi({ store: createStore(calls), rateLimiter }, async ({ get }) => {
    const denied = await get('/users?q=owner', 'owner');
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('retry-after'), '13');
    const limit = calls.find(call => call[0] === 'limit');
    assert.match(limit[1], /^admin\./);
    assert.equal(limit[2], 'admin:owner-id', 'limits are keyed to the admin, not shared with user limits');
    assert.equal(calls.some(call => call[0] === 'users'), false);
    assert.equal((await get('/overview?range=all', 'owner')).status, 400);
  });
});

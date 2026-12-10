import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createAdminRouter } from '../src/modules/admin/routes.ts';
import {
  MAIL_RECIPIENT_CAP, createMailService, parseComposeDraft, parseSelection, personalize,
} from '../src/modules/admin/mail.ts';

const ORIGIN = 'https://intake.test';
const ALL = { kind: 'segment', segment: 'all' };

const config = {
  provider: 'memory',
  baseUrl: '',
  apiKey: '',
  fromEmail: 'hello@intake.test',
  fromName: 'Intake',
  replyTo: null,
  welcomeFromEmail: 'daniel@intake.test',
  welcomeFromName: 'Daniel from Intake',
  welcomeReplyTo: null,
  senderId: null,
  timeoutMs: 1000,
  maxAttempts: 1,
  webhookSecret: '',
  templateAliases: {},
  appOrigin: ORIGIN,
  marketingOrigin: 'https://intake.test',
  configured: true,
};

const DRAFT = {
  subject: 'A small change to your Intake account',
  heading: 'A small change',
  body: 'Hi {{name}},\n\nWe moved the dashboard a little.\n\n{{email}} is still your sign-in address.',
  buttonLabel: 'Open the dashboard',
  buttonUrl: '/app',
};
const draft = (overrides = {}) => parseComposeDraft({ ...DRAFT, ...overrides }, ORIGIN).draft;

function user(index) {
  return {
    id: `user_${String(index).padStart(3, '0')}`,
    name: `Person ${index}`,
    email: `person${index}@example.com`,
    verified: index % 2 === 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function fakeStore(users, { ready = true } = {}) {
  const recorded = [];
  const inSegment = segment => users.filter(entry => (segment === 'verified' ? entry.verified : segment === 'unverified' ? !entry.verified : true));
  const match = selection => (selection.kind === 'segment' ? inSegment(selection.segment) : users.filter(entry => selection.ids.includes(entry.id)));
  return {
    recorded,
    async ready() { return ready; },
    async count(selection) { return match(selection).length; },
    async resolve(selection, limit) { return match(selection).slice(0, limit); },
    async search({ query, segment, limit, offset }) {
      const hits = inSegment(segment).filter(entry => !query || entry.email.includes(query) || entry.name.toLowerCase().includes(query.toLowerCase()));
      return { items: hits.slice(offset, offset + limit), total: hits.length };
    },
    async record(record) { recorded.push(record); },
    async recent(limit) { return recorded.slice(-limit).reverse(); },
  };
}

function build(users, storeOptions) {
  const store = fakeStore(users, storeOptions);
  const calls = [];
  const email = {
    calls,
    async send(request) {
      calls.push(request);
      return { status: 'sent', deliveryId: `emd_${calls.length}`, providerMessageId: `em_${calls.length}`, replayed: false };
    },
  };
  const service = createMailService({ store, config, send: email.send, now: () => new Date('2026-10-24T09:00:00.000Z') });
  return { store, email, service };
}

const sendInput = (previewId, confirmedRecipients, selection = ALL) => ({ draft: draft(), selection, previewId, confirmedRecipients, adminUserId: 'admin_1' });

test('a draft is validated the same way on preview and on send', () => {
  const ok = parseComposeDraft(DRAFT, ORIGIN);
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.buttonUrl, `${ORIGIN}/app`, 'a path is resolved against the app origin');
  const cases = [
    [{ subject: '   ' }, 'subject', 'an empty subject'],
    [{ subject: 'Hello\nthere' }, null, 'a subject is one line'],
    [{ buttonUrl: 'javascript:alert(1)' }, 'buttonUrl', 'a non-https link'],
    [{ buttonUrl: '' }, null, 'a button without a destination'],
    [{ body: 'Hi {{first_name}}' }, 'body', 'an unknown placeholder is refused, not shipped literally'],
    [{ body: 'x'.repeat(6001) }, null, 'an over-long body'],
  ];
  for (const [overrides, field, message] of cases) {
    const result = parseComposeDraft({ ...DRAFT, ...overrides }, ORIGIN);
    assert.equal(result.ok, false, message);
    if (field) assert.ok(result.errors[field], `${message}: error on ${field}`);
  }
  assert.match(parseComposeDraft({ ...DRAFT, body: 'Hi {{first_name}}' }, ORIGIN).errors.body, /\{\{first_name\}\}/);
});

test('selection parsing accepts only segments and bounded id lists', () => {
  assert.deepEqual(parseSelection({ kind: 'segment', segment: 'verified' }), { kind: 'segment', segment: 'verified' });
  assert.deepEqual(parseSelection({ kind: 'ids', ids: ['a', 'a', 'b'] }), { kind: 'ids', ids: ['a', 'b'] });
  for (const bad of [{ kind: 'segment', segment: 'everyone' }, { kind: 'ids', ids: [] }, { kind: 'ids', ids: ['ok', 42] }, null]) {
    assert.equal(parseSelection(bad), null, JSON.stringify(bad));
  }
});

test('placeholders resolve per recipient, never from the browser', () => {
  assert.equal(personalize('Hi {{name}} ({{email}})', { name: 'Ada Lovelace', email: 'ada@example.com' }), 'Hi Ada (ada@example.com)');
  assert.equal(personalize('Hi {{ name }}', { name: '', email: 'x@y.zz' }), 'Hi ');
});

test('the preview is rendered by the server from the same template as the send', async () => {
  const { service } = build([user(1), user(2)]);
  const preview = await service.preview({ draft: draft(), selection: ALL });
  assert.match(preview.previewId, /^[0-9a-f-]{36}$/);
  assert.equal(preview.subject, DRAFT.subject);
  const { total, cap, overCap } = preview.recipients;
  assert.deepEqual({ total, cap, overCap }, { total: 2, cap: MAIL_RECIPIENT_CAP, overCap: false });
  assert.equal(preview.sample.name, 'Person');
  assert.equal(preview.sample.email, 'p***@example.com', 'the sample address is masked');
  assert.match(preview.html, /Hi Person,/);
  assert.match(preview.html, /Open the dashboard/, 'the button is rendered');
  assert.match(preview.html, new RegExp(`${ORIGIN}/app`));
  assert.ok(preview.text.includes('We moved the dashboard'), 'a plaintext alternative is produced too');
  assert.deepEqual(preview.tokens, ['email', 'name']);
});

test('copy is escaped, so a composed note cannot inject markup into the email', async () => {
  const { service } = build([user(1)]);
  const preview = await service.preview({ draft: draft({ body: 'Hello <script>alert(1)</script> & "friends"' }), selection: ALL });
  assert.ok(!preview.html.includes('<script>'));
  assert.match(preview.html, /&lt;script&gt;/);
  assert.match(preview.html, /&amp; &quot;friends&quot;/);
});

test('a send is one message per recipient, each with its own idempotency event id', async () => {
  const users = [user(1), user(2), user(3)];
  const { service, email, store } = build(users);
  const preview = await service.preview({ draft: draft(), selection: ALL });
  const result = await service.send(sendInput(preview.previewId, 3));
  assert.equal(result.total, 3);
  assert.equal(result.sent, 3);
  assert.equal(email.calls.length, 3, 'one delivery per person, not one batch');
  assert.deepEqual(email.calls.map(call => call.to).sort(), users.map(entry => entry.email).sort());
  assert.equal(new Set(email.calls.map(call => call.eventId)).size, 3);
  assert.ok(email.calls.every(call => call.eventId.startsWith(`${preview.previewId}:`)));
  assert.ok(email.calls.every(call => call.type === 'admin_message'));
  assert.ok(email.calls.every(call => call.variables.adminBody.includes('still your sign-in address')));
  assert.match(email.calls[0].variables.adminBody, /person1@example\.com/, 'each body greets its own recipient');
  assert.ok(!email.calls[0].variables.adminBody.includes('person2@example.com'));
  assert.deepEqual(store.recorded.map(entry => entry.id), [preview.previewId]);
  const [record] = store.recorded;
  assert.deepEqual({ sent: record.sent, failed: record.failed, recipients: record.recipients }, { sent: 3, failed: 0, recipients: 3 });

  // Re-sending the same preview reuses the same event ids: the key comes from the preview, not the clock.
  await service.send(sendInput(preview.previewId, 3));
  assert.deepEqual(email.calls.slice(3).map(call => call.eventId).sort(), email.calls.slice(0, 3).map(call => call.eventId).sort());
});

test('a failed or skipped recipient is reported per person instead of hidden in a total', async () => {
  const users = [user(1), user(2), user(3)];
  const outcomes = ['ok', 'skip', 'fail'];
  const service = createMailService({
    store: fakeStore(users),
    config,
    async send() {
      const next = outcomes.shift();
      if (next === 'skip') return { status: 'skipped', deliveryId: 'd', reason: 'suppressed' };
      if (next === 'fail') return { status: 'failed', deliveryId: 'd', errorCode: 'email_provider_unavailable', retryable: true };
      return { status: 'sent', deliveryId: 'd', providerMessageId: 'em_1', replayed: false };
    },
  });
  const result = await service.send(sendInput('preview-0001', 3, { kind: 'ids', ids: users.map(entry => entry.id) }));
  assert.deepEqual([result.sent, result.skipped, result.failed], [1, 1, 1]);
  assert.equal(result.results.find(entry => entry.status === 'failed').errorCode, 'email_provider_unavailable');
  assert.ok(result.results.every(entry => entry.email.includes('*')), 'result rows carry masked addresses');
});

test('the recipient cap and the confirmed count are both enforced server-side', async () => {
  const { service, email } = build(Array.from({ length: MAIL_RECIPIENT_CAP + 1 }, (_value, index) => user(index + 1)));
  const preview = await service.preview({ draft: draft(), selection: ALL });
  assert.equal(preview.recipients.overCap, true);
  assert.equal(preview.recipients.total, MAIL_RECIPIENT_CAP + 1);
  await assert.rejects(service.send(sendInput(preview.previewId, MAIL_RECIPIENT_CAP + 1)), error => error.code === 'recipient_cap' && error.status === 400);
  assert.equal(email.calls.length, 0, 'nothing is sent when the selection is too large');

  const verified = { kind: 'segment', segment: 'verified' };
  const mismatched = await service.preview({ draft: draft(), selection: verified });
  await assert.rejects(service.send(sendInput(mismatched.previewId, 999, verified)), error => error.code === 'recipient_count_changed' && error.status === 409);
  await assert.rejects(service.send(sendInput('preview-0002', 0, { kind: 'ids', ids: ['nobody'] })), error => error.code === 'no_recipients');
});

test('without the send-log table nothing is sent and nothing is claimed', async () => {
  const { service, email } = build([user(1), user(2)], { ready: false });
  const preview = await service.preview({ draft: draft(), selection: ALL });
  assert.equal(preview.ready, false, 'the dashboard is told the log is missing before it offers a send');
  await assert.rejects(service.send(sendInput(preview.previewId, 2)), error => error.code === 'mail_unavailable' && error.status === 503);
  assert.equal(email.calls.length, 0);
});

const adminStore = {
  async getIdentity(id) {
    if (id === 'owner-id') return { id, name: 'Owner', email: 'owner@example.com', emailVerified: true };
    if (id === 'regular-id') return { id, name: 'Regular', email: 'regular@example.com', emailVerified: true };
    return null;
  },
};

function cookieSession(req) {
  const cookie = req.headers.cookie ?? '';
  if (cookie.includes('sid=owner')) return { id: 'owner-id' };
  if (cookie.includes('sid=regular')) return { id: 'regular-id' };
  return null;
}

async function withApi(mail, fn) {
  const app = express();
  app.use('/api/admin', createAdminRouter({
    store: adminStore,
    getSession: cookieSession,
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    env: { ADMIN_EMAILS: 'owner@example.com' },
    mail,
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin/mail`;
  const call = (path, { sid = 'owner', body } = {}) => fetch(`${base}${path}`, body
    ? { method: 'POST', headers: { cookie: `sid=${sid}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { headers: sid ? { cookie: `sid=${sid}` } : {} });
  try { await fn(call); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('composed mail sits behind the same admin gate as everything else', async () => {
  const { service } = build([user(1), user(2)]);
  await withApi(service, async call => {
    assert.equal((await call('/recipients', { sid: null })).status, 401);
    assert.equal((await call('/recipients', { sid: 'regular' })).status, 403, 'a signed-in non-admin cannot enumerate addresses');
    const denied = await call('/send', { sid: 'regular', body: { draft: DRAFT, selection: ALL, previewId: 'preview-0003', confirmedRecipients: 2 } });
    assert.equal(denied.status, 403);
  });
});

test('the route round-trip previews, refuses an unconfirmed count, and then sends', async () => {
  const { service, email } = build([user(1), user(2)]);
  await withApi(service, async call => {
    const people = await call('/recipients?q=person&page=1&limit=10');
    assert.equal(people.status, 200);
    const listing = await people.json();
    assert.equal(listing.total, 2);
    assert.equal(listing.items[0].email, 'person1@example.com', 'an allowlisted admin may see addresses');
    const verified = await (await call('/recipients?segment=verified&page=1&limit=10')).json();
    assert.equal(verified.total, 1, 'the picker can narrow the directory to one segment');
    assert.equal(verified.cap, MAIL_RECIPIENT_CAP);

    const previewResponse = await call('/preview', { body: { draft: DRAFT, selection: ALL } });
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    assert.match(preview.html, /Hi Person,/);
    assert.equal(preview.recipients.total, 2);

    const unconfirmed = await call('/send', { body: { draft: DRAFT, selection: ALL, previewId: preview.previewId, confirmedRecipients: 1 } });
    assert.equal(unconfirmed.status, 409);
    assert.equal((await unconfirmed.json()).error, 'recipient_count_changed');
    assert.equal(email.calls.length, 0);

    const sent = await call('/send', { body: { draft: DRAFT, selection: ALL, previewId: preview.previewId, confirmedRecipients: 2 } });
    assert.equal(sent.status, 200);
    assert.equal((await sent.json()).sent, 2);
    assert.equal(email.calls.length, 2);
    const history = await (await call('/sends')).json();
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].subject, DRAFT.subject);
  });
});

test('malformed bodies are rejected before any email is composed', async () => {
  const { service, email } = build([user(1)]);
  await withApi(service, async call => {
    for (const [body, error] of [
      [{ draft: { ...DRAFT, subject: '' }, selection: ALL }, 'invalid_draft'],
      [{ draft: DRAFT, selection: { kind: 'segment', segment: 'everyone' } }, 'invalid_selection'],
    ]) {
      const response = await call('/preview', { body });
      assert.equal(response.status, 400, error);
      assert.equal((await response.json()).error, error);
    }
    assert.equal(email.calls.length, 0);
  });
});

test('without a mail stack the routes say so instead of pretending to send', async () => {
  await withApi(undefined, async call => {
    const response = await call('/preview', { body: { draft: DRAFT, selection: ALL } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'mail_unavailable');
  });
});

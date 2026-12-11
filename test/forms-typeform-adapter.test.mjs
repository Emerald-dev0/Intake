import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTokenCipher, credentialAad } from '../src/modules/providers/crypto.ts';
import { createMemoryStore } from '../src/modules/providers/memory-store.ts';
import { createProviderService } from '../src/modules/providers/service.ts';
import { createTypeformProvider, TYPEFORM_SCOPE } from '../src/modules/forms/providers/typeform/adapter.ts';
import { createTypeformClient } from '../src/modules/forms/providers/typeform/client.ts';
import { providerEnv, failureOf, form, shortText, when } from './helpers/forms-harness.mjs';

const SCOPES = ['forms:read', TYPEFORM_SCOPE];
const API_ORIGIN = 'https://api.typeform.com';
const NEED = { id: 'need', type: 'multiple_choice', title: 'Need accommodation?', options: ['Yes', 'No'], required: true };
const NIGHTS = shortText('nights', { title: 'Nights', ...when('need', 'Yes') });
const SIMPLE = form([shortText('name', { title: 'Full name', required: true }), { id: 'level', type: 'multiple_choice', title: 'Level', options: ['100', '200'] }], { title: 'Intake Typeform', description: 'A short form.' });

/** A stateful stand-in for the Typeform Create/Responses API at the HTTP boundary. */
export function createFakeTypeform(options = {}) {
  const accepted = new Set(options.tokens ?? ['ACCESS_TOKEN_OF_USER-A']);
  const forms = new Map();
  const calls = [];
  const failures = [];
  let counter = 0;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const links = id => ({ display: `https://form.typeform.com/to/${id}`, edit: `https://admin.typeform.com/form/${id}/edit` });

  async function fetchLike(input, init = {}) {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const method = init.method ?? 'GET';
    const path = url.pathname;
    const operation = path === '/forms' && method === 'POST' ? 'forms.create'
      : path === '/me' ? 'me.get'
      : /^\/forms\/[^/]+$/.test(path) && method === 'GET' ? 'forms.get'
      : 'unknown';
    calls.push({ operation, method, url: url.toString(), path, authorization: headers.get('authorization'), contentType: headers.get('content-type'), redirect: init.redirect, hasSignal: !!init.signal, body: body === undefined ? undefined : structuredClone(body) });
    if (url.origin !== API_ORIGIN) return json(404, { code: 'NOT_FOUND' });
    if (!accepted.has((headers.get('authorization') ?? '').replace(/^Bearer /, ''))) return json(401, { code: 'AUTHENTICATION_FAILED', description: 'invalid token' });

    const index = failures.findIndex(item => item.operation === operation);
    const injected = index < 0 ? null : failures.splice(index, 1)[0];
    if (injected?.network) throw new TypeError('fetch failed');
    if (injected?.timeout) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (injected?.respond) return json(injected.respond.status ?? 200, injected.respond.body);

    if (operation === 'forms.create') {
      if (typeof body?.title !== 'string' || !body.title) return json(400, { code: 'VALIDATION_ERROR', description: 'title is required' });
      const id = `tf${String(++counter).padStart(8, '0')}`;
      forms.set(id, {
        id, title: body.title, type: 'form',
        fields: structuredClone(body.fields ?? []), logic: structuredClone(body.logic ?? []),
        settings: structuredClone(body.settings ?? null), theme: structuredClone(body.theme ?? null),
        welcome_screens: structuredClone(body.welcome_screens ?? []), thankyou_screens: structuredClone(body.thankyou_screens ?? []),
        created_at: '2026-09-29T09:00:00Z', updated_at: '2026-09-29T09:00:00Z',
      });
      return json(200, { id, title: body.title, _links: links(id) });
    }
    if (operation === 'forms.get') {
      const record = forms.get(path.split('/').pop());
      return record ? json(200, { ...record, _links: links(record.id) }) : json(404, { code: 'NOT_FOUND', description: 'form not found' });
    }
    if (operation === 'me.get') return json(200, { id: options.accountId ?? 'typeform-account-1', email: 'owner@example.test', name: 'Owner', account_type: 'personal', plan: 'basic' });
    return json(404, { code: 'NOT_FOUND' });
  }

  return {
    fetch: fetchLike, calls, forms,
    acceptToken: value => accepted.add(value),
    revokeToken: value => accepted.delete(value),
    failOn: (operation, spec) => failures.push({ operation, ...spec }),
    callsTo: operation => calls.filter(call => call.operation === operation),
    lastForm: () => [...forms.values()].at(-1),
  };
}

/** The whole Typeform side of the system with nothing real in it beyond the HTTP boundary. */
export function createTypeformWorld() {
  const env = { ...providerEnv(), TYPEFORM_OAUTH_CLIENT_ID: 'test-typeform-client-id', TYPEFORM_OAUTH_CLIENT_SECRET: 'test-typeform-client-secret' };
  const clock = { time: new Date('2026-09-29T09:00:00Z') };
  const now = () => new Date(clock.time);
  const cipher = createTokenCipher({ authSecret: 'test-secret-must-be-at-least-32-characters' });
  const store = createMemoryStore();
  const fake = createFakeTypeform({ tokens: [] });
  const refuse = async () => { throw new Error('the typeform tests never refresh tokens or call identity endpoints'); };
  const service = createProviderService({ store, http: { postForm: refuse, getJson: refuse }, cipher, env, now });
  const lookups = [];
  const rejections = [];
  const logs = [];
  const log = (event, fields) => logs.push({ event, ...fields });

  async function connect(userId) {
    const access = `ACCESS_TOKEN_OF_${userId.toUpperCase()}`;
    fake.acceptToken(access);
    const saved = await store.saveConnection({
      id: `connection-${userId}`, userId, provider: 'typeform', status: 'connected',
      externalAccountId: `typeform-account-of-${userId}`, externalAccountEmail: `${userId}@example.test`, externalAccountLabel: `${userId} on Typeform`,
      scopes: SCOPES,
      accessTokenCiphertext: cipher.encrypt(access, credentialAad(userId, 'typeform', 'access')),
      accessTokenExpiresAt: new Date(clock.time.getTime() + 3_600_000),
      refreshTokenCiphertext: cipher.encrypt(`REFRESH_TOKEN_OF_${userId.toUpperCase()}`, credentialAad(userId, 'typeform', 'refresh')),
      lastAuthorizedAt: new Date(clock.time), lastRefreshedAt: null,
    });
    if (!saved.ok) throw new Error('could not seed the connection');
  }

  const provider = createTypeformProvider({
    getConnection: (userId, id) => { lookups.push([userId, id]); return service.getAuthorizedConnection(userId, id); },
    reportAuthorizationRejected: (userId, id) => { rejections.push([userId, id]); return service.reportAuthorizationRejected(userId, id); },
    client: createTypeformClient({ fetchImpl: fake.fetch }),
  });
  return { env, now, store, fake, service, lookups, rejections, logs, log, connect, provider };
}

async function connected() {
  const world = createTypeformWorld();
  await world.connect('user-a');
  return world;
}
const createTypeform = (world, specification) => world.provider.createForm('user-a', specification, { requestId: 'req_test', log: world.log });

test('creates the whole Typeform in one request with API wire names, then reports the created form', async () => {
  const world = await connected();
  const created = await createTypeform(world, SIMPLE);
  assert.deepEqual(world.fake.calls.map(call => call.operation), ['forms.create']);
  const [create] = world.fake.calls;
  assert.equal(create.method, 'POST');
  assert.equal(create.url, `${API_ORIGIN}/forms`);
  assert.equal(create.authorization, 'Bearer ACCESS_TOKEN_OF_USER-A', 'the connected user\'s own token');
  assert.equal(create.contentType, 'application/json');
  assert.equal(create.redirect, 'error', 'a redirect can never carry the token elsewhere');
  assert.equal(create.hasSignal, true, 'every request has a timeout');

  const { body } = create;
  assert.equal(body.title, 'Intake Typeform');
  assert.deepEqual(body.fields.map(field => field.type), ['short_text', 'multiple_choice']);
  assert.equal(body.settings.language, 'en');
  assert.equal(body.settings.is_public, true, 'settings use the API wire names');
  assert.equal(body.fields[1].properties.allow_multiple_selection, false);
  assert.equal(body.welcome_screens.length, 1);
  assert.equal(body.welcome_screens[0].properties.show_button, true);
  assert.equal(body.thankyou_screens.length, 1);
  assert.equal(body.thankyou_screens[0].properties.show_button, false);
  assert.equal('email' in (body.fields[0].validations ?? {}), false);
  assert.equal('theme' in body, false, 'omitting the theme lets Typeform apply its default');
  for (const [where, camelCase] of [[body.settings, 'isPublic'], [body.settings, 'showTypeformBranding'], [body.welcome_screens[0].properties, 'showButton'], [body.thankyou_screens[0].properties, 'buttonMode'], [body.fields[1].properties, 'allowMultiple']]) {
    assert.equal(camelCase in where, false, `no internal name ${camelCase} on the wire`);
  }

  const id = world.fake.lastForm().id;
  assert.deepEqual(created, {
    ...created,
    provider: 'typeform', providerFormId: id, title: 'Intake Typeform', published: true,
    responderUrl: `https://form.typeform.com/to/${id}`, editUrl: `https://admin.typeform.com/form/${id}/edit`,
    externalAccountId: 'typeform-account-of-user-a',
  });
  const logged = JSON.stringify(world.logs);
  for (const secret of ['ACCESS_TOKEN_OF_USER-A', 'REFRESH_TOKEN_OF_USER-A', 'test-typeform-client-secret', 'Bearer ']) assert.equal(logged.includes(secret), false, `a credential appeared in logs: ${secret}`);
});

test('visibility rules ride along as Typeform logic, and choice fields use Typeform property names', async () => {
  const world = await connected();
  await createTypeform(world, form([NEED, NIGHTS], { title: 'Routed' }));
  const [logic] = world.fake.calls[0].body.logic;
  assert.equal(world.fake.calls[0].body.logic.length, 1);
  assert.deepEqual([logic.type, logic.ref], ['field', 'q_need']);
  const [action] = logic.actions;
  assert.equal(action.action, 'jump');
  assert.equal(action.condition.op, 'is_not', 'every answer except the visible one skips the group');
  assert.deepEqual(action.condition.vars, [{ type: 'field', value: 'q_need' }, { type: 'choice', value: 'q_need_choice_0' }]);
  assert.deepEqual(action.details.to, { type: 'thankyou', value: 'thankyou' }, 'the group is last, so the jump ends the form');

  await createTypeform(world, form([
    { id: 'dept', type: 'dropdown', title: 'Department', options: ['Science', 'Arts'], required: true },
    { id: 'skills', type: 'checkboxes', title: 'Skills', options: ['Design', 'Code'], required: false },
  ], { title: 'Choices' }));
  const [dropdown, checkboxes] = world.fake.calls[1].body.fields;
  assert.equal('allow_multiple_selection' in dropdown.properties, false, 'dropdowns do not take a multi-select flag');
  assert.equal('ref' in dropdown.properties.choices[0], false, 'dropdown choices have no refs');
  assert.equal(checkboxes.properties.allow_multiple_selection, true, 'checkboxes are a multi-select multiple choice');
  assert.equal(checkboxes.properties.choices[0].ref, 'q_skills_choice_0');
});

test('an invalid specification or a layout Typeform cannot express is refused before any request', async () => {
  const world = await connected();
  const invalid = await failureOf(createTypeform(world, form([{ id: 'q', type: 'rating', title: 'Rate us' }])));
  assert.equal(invalid.info.code, 'validation_failed');
  assert.equal(world.lookups.length, 0, 'the connection is not even read');
  const misplaced = await failureOf(createTypeform(world, form([NEED, shortText('middle', { title: 'Something else' }), NIGHTS], { title: 'Misplaced' })));
  assert.equal(misplaced.info.code, 'unsupported_by_provider');
  assert.match(misplaced.info.message, /Typeform/i);
  assert.equal(world.fake.calls.length, 0, 'nothing is sent when the form cannot be represented');
});

test('retrieveForm maps the form into the shared snapshot shape, and refuses a malformed id without contacting Typeform', async () => {
  const world = await connected();
  const created = await createTypeform(world, SIMPLE);
  const retrieved = await world.provider.retrieveForm('user-a', created.providerFormId, { requestId: 'req_get', log: world.log });
  assert.equal(retrieved.current.providerFormId, created.providerFormId);
  assert.equal(retrieved.current.title, 'Intake Typeform');
  assert.deepEqual(retrieved.current.items.map(item => item.title), ['Full name', 'Level']);
  assert.equal(retrieved.current.items[0].required, true);
  assert.equal(retrieved.externalAccountId, 'typeform-account-of-user-a');
  assert.equal(world.fake.callsTo('forms.get').length, 1);

  const before = world.fake.calls.length;
  const error = await failureOf(world.provider.retrieveForm('user-a', 'short', { requestId: 'req_bad', log: world.log }));
  assert.deepEqual([error.info.code, error.info.outcome], ['invalid_request', 'not_created']);
  assert.equal(world.fake.calls.length, before);
});

test('connection and Typeform failures are classified, and an unconfirmed create is never offered as retryable', async () => {
  const cases = [
    ['disconnected', { connect: false }, { code: 'provider_not_connected', stage: 'connection' }],
    ['revoked token', { revoke: true }, { code: 'provider_reauthorization_required', outcome: 'not_created' }],
    ['rate limited', { fail: { respond: { status: 429, body: { code: 'TOO_MANY_REQUESTS', description: 'slow down' } } } }, { code: 'provider_rate_limited', retryable: true, outcome: 'not_created' }],
    ['5xx: Typeform may have made the form', { fail: { respond: { status: 503, body: { code: 'INTERNAL_ERROR' } } } }, { code: 'provider_error', outcome: 'unknown' }, /may or may not exist/],
    ['timeout: a form may exist', { fail: { timeout: true } }, { code: 'provider_unavailable', outcome: 'unknown', retryable: false }],
  ];
  for (const [name, setup, expected, message] of cases) {
    const world = createTypeformWorld();
    if (setup.connect !== false) await world.connect('user-a');
    if (setup.revoke) world.fake.revokeToken('ACCESS_TOKEN_OF_USER-A');
    if (setup.fail) world.fake.failOn('forms.create', setup.fail);
    const error = await failureOf(createTypeform(world, SIMPLE));
    for (const [key, value] of Object.entries(expected)) assert.equal(error.info[key], value, `${name}: ${key}`);
    if (message) assert.match(error.info.message, message, name);
    if (setup.connect === false) assert.equal(world.fake.calls.length, 0, `${name}: no request`);
    if (setup.revoke) assert.deepEqual(world.rejections, [['user-a', 'typeform']], 'the rejection is recorded so the connection is marked for reauth');
  }
});

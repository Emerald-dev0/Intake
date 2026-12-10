import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMS_BODY_SCOPE, createGoogleFormsProvider } from '../src/modules/forms/providers/google/adapter.ts';
import { createGoogleFormsClient, createdItemId, isFormId, GoogleFormsApiError } from '../src/modules/forms/providers/google/client.ts';
import { providerDefinition } from '../src/modules/providers/registry.ts';
import { useProviderService } from '../src/modules/providers/service.ts';
import { CLIENT_SECRET, REFRESHED_TOKEN, createGoogleForm, createWorld, failureOf, form, providerEnv, shortText, when, yesNo } from './helpers/forms-harness.mjs';

const SIMPLE = form([shortText('name', { title: 'Full name', required: true }), { id: 'level', type: 'multiple_choice', title: 'Level', options: ['100', '200'] }], { title: 'Intake test', description: 'A short form.' });
const ROUTED = form([shortText('name'), yesNo(), shortText('nights', { title: 'Nights', ...when('need', 'Yes') }), shortText('contact', { title: 'Contact' })], { title: 'Routed' });
const PUBLISHED = { isPublished: true, isAcceptingResponses: true };
const UNPUBLISHED = { isPublished: false, isAcceptingResponses: false };

async function connectedWorld(options) {
  const world = createWorld(options);
  await world.connect('user-a');
  return world;
}

/** Create SIMPLE as user-a after one Google operation is set to fail. */
async function failingAt(operation, failure, specification = SIMPLE) {
  const world = await connectedWorld();
  world.fake.failOn(operation, failure);
  return { world, error: await failureOf(createGoogleForm(world, specification)) };
}

/** Create through an adapter with some of the world's dependencies replaced. */
const createWith = (world, overrides) => createGoogleFormsProvider({ ...world.google, ...overrides }).createForm('user-a', SIMPLE, { requestId: 'req_x', log: world.log });

/** Each expected field must match the error info: regexes are matched, everything else deep-equal. */
function expectInfo(info, expected, label = '') {
  for (const [key, value] of Object.entries(expected)) {
    if (value instanceof RegExp) assert.match(info[key], value, `${label} ${key}`);
    else assert.deepEqual(info[key], value, `${label} ${key}`);
  }
}

function assertNoSecrets(world, ...values) {
  const haystack = JSON.stringify([world.logs, ...values]);
  for (const secret of ['ACCESS_TOKEN_OF_USER-A', 'REFRESH_TOKEN_OF_USER-A', 'ACCESS_TOKEN_OF_USER-B', 'REFRESH_TOKEN_OF_USER-B', REFRESHED_TOKEN, CLIENT_SECRET, 'Bearer ']) {
    assert.equal(haystack.includes(secret), false, `a credential appeared where it must not: ${secret}`);
  }
}

test('creates the form, adds everything with batchUpdate, then publishes: the documented Google sequence', async () => {
  const world = await connectedWorld();
  const created = await createGoogleForm(world, SIMPLE);
  const calls = world.fake.calls;
  assert.deepEqual(calls.map(call => call.operation), ['forms.create', 'forms.batchUpdate', 'forms.setPublishSettings']);
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.ok(call.url.startsWith('https://forms.googleapis.com/v1/forms'), call.url);
    assert.equal(call.authorization, 'Bearer ACCESS_TOKEN_OF_USER-A', 'the connected user\'s own token');
    assert.equal(call.contentType, 'application/json');
    assert.equal(call.redirect, 'error', 'a redirect can never carry the token elsewhere');
    assert.equal(call.hasSignal, true, 'every request has a timeout');
  }

  const [create, batch, publish] = calls;
  assert.equal(create.path, '/v1/forms');
  assert.deepEqual(create.query, { unpublished: 'true' }, 'a half-built form must never accept responses');
  assert.deepEqual(create.body, { info: { title: 'Intake test', documentTitle: 'Intake test' } }, 'forms.create copies only the title');
  assert.equal(batch.path, `/v1/forms/${created.providerFormId}:batchUpdate`);
  assert.deepEqual(batch.body.requests[0], { updateFormInfo: { info: { description: 'A short form.' }, updateMask: 'description' } });
  assert.equal(batch.body.requests.filter(request => request.createItem).length, 2);
  assert.equal(batch.body.requests[1].createItem.location.index, 0);
  assert.equal(publish.path, `/v1/forms/${created.providerFormId}:setPublishSettings`);
  assert.deepEqual(publish.body, { publishSettings: { publishState: PUBLISHED } });
  assert.equal('updateMask' in publish.body, false);

  const google = world.fake.lastForm();
  assert.deepEqual(google.publishState, PUBLISHED);
  assert.equal(google.info.description, 'A short form.');
  assert.deepEqual(google.items.map(item => item.title), ['Full name', 'Level']);
  assertNoSecrets(world);
});

test('a routed form takes one more batchUpdate before publishing, and each request is logged with its stage', async () => {
  const world = await connectedWorld();
  await createGoogleForm(world, ROUTED);
  assert.deepEqual(world.fake.calls.map(call => call.operation), ['forms.create', 'forms.batchUpdate', 'forms.batchUpdate', 'forms.setPublishSettings']);
  for (const call of world.fake.calls) assert.equal(new URL(call.url).origin, 'https://forms.googleapis.com', 'only ever talks to forms.googleapis.com');
  const google = world.fake.lastForm();
  assert.equal(google.items.filter(item => item.questionItem).length, 4);
  assert.deepEqual(google.publishState, PUBLISHED);

  const requests = world.logs.filter(entry => entry.event === 'form.create.provider_request');
  assert.deepEqual(requests.map(entry => [entry.operation, entry.stage]), [
    ['forms.create', 'create'],
    ['forms.batchUpdate', 'add_questions'],
    ['forms.batchUpdate', 'configure_logic'],
    ['forms.setPublishSettings', 'publish'],
  ]);
  assert.ok(requests.every(entry => entry.requestId === 'req_test' && entry.provider === 'google'));
  assert.equal(world.logs.some(entry => entry.event === 'form.create.provider_failed'), false);
  assertNoSecrets(world);
});

test('the result contains only what Intake needs, taken from Google\'s answers', async () => {
  const world = await connectedWorld();
  const created = await createGoogleForm(world, form([{ id: 'mail', type: 'email', title: 'Email' }], { title: 'Mapping' }));
  const google = world.fake.lastForm();
  assert.deepEqual(created, {
    provider: 'google',
    providerFormId: google.formId,
    title: 'Mapping',
    editUrl: `https://docs.google.com/forms/d/${google.formId}/edit`,
    responderUrl: google.responderUri,
    published: true,
    warnings: [created.warnings[0]],
    externalAccountId: 'google-account-of-user-a',
  });
  assert.equal(created.warnings[0].code, 'email_validation_unavailable');
  assert.equal(JSON.stringify(created).includes('revisionId'), false, 'no raw Google fields');
});

test('a responder link is only used if it is an https Google Forms address', async () => {
  for (const responderUri of ['https://evil.example/forms/viewform', 'javascript:alert(1)', 'http://docs.google.com/forms/d/e/x/viewform', 'https://docs.google.com.evil.example/forms/d/e/x/viewform', '//docs.google.com/forms']) {
    const world = await connectedWorld({ fake: { responderUri: () => responderUri } });
    const created = await createGoogleForm(world, SIMPLE);
    assert.equal(created.responderUrl, undefined, `${responderUri} must not be passed on`);
    assert.match(created.editUrl, /^https:\/\/docs\.google\.com\/forms\/d\/[A-Za-z0-9_-]+\/edit$/, 'the edit link is built from the id, not taken from Google');
  }
});

test('an unusable create response stops the build: nothing is guessed and no further request is made', async () => {
  for (const body of [{ formId: '../../evil', responderUri: 'https://docs.google.com/x' }, { formId: 'a/b/c/d/e/f/g/h' }, { formId: 12345678 }, { responderUri: 'https://docs.google.com/x' }, {}]) {
    const { world, error } = await failingAt('forms.create', { respond: { body } });
    // Google said yes but gave no usable id, so a form may exist.
    expectInfo(error.info, { code: 'provider_error', stage: 'create', outcome: 'unknown', partialForm: undefined }, JSON.stringify(body));
    assert.equal(world.fake.calls.length, 1, 'no request is built from an id that failed the check');
  }
});

test('an invalid or inexpressible specification makes zero provider requests and does not even read the connection', async () => {
  const world = await connectedWorld();
  for (const input of [
    { title: '', questions: [shortText('a')] },
    { title: 'T', questions: [] },
    { title: 'T', questions: [{ id: 'q', type: 'dropdown', title: 'Pick' }] },
    { title: 'T', questions: [{ id: 'q', type: 'signature', title: 'Sign' }] },
    { title: 'T', questions: [shortText('a'), shortText('a')] },
    { title: 'T', questions: [shortText('a', when('ghost', 'Yes'))] },
    null,
    'not an object',
  ]) {
    const error = await failureOf(world.provider.createForm('user-a', input));
    expectInfo(error.info, { code: 'validation_failed', outcome: 'not_created' }, JSON.stringify(input));
    assert.ok(error.info.issues.length > 0);
  }
  const layout = await failureOf(world.provider.createForm('user-a', form([yesNo(), shortText('a', when('need', 'Yes')), shortText('b', when('need', 'No'))])));
  expectInfo(layout.info, { code: 'unsupported_by_provider', outcome: 'not_created' });
  assert.ok(layout.info.issues.some(issue => issue.code === 'google_condition_placement'));
  assert.equal(world.fake.calls.length, 0);
  assert.equal(world.lookups.length, 0, 'no token was fetched or refreshed for a specification that can never be created');
});

test('a missing, expired, revoked or unrenewable connection refuses before any Google request', async () => {
  const cases = [
    { name: 'no connection', expect: { code: 'provider_not_connected', stage: 'connection', outcome: 'not_created', message: /Connect Google Forms/ } },
    { name: 'expired with no refresh token', connection: { expiresInMs: -5000, refresh: null }, expect: { code: 'provider_reauthorization_required', stage: 'connection', message: /Reconnect Google/ } },
    { name: 'marked for reauthorization', connection: { status: 'reauthorization_required' }, expect: { code: 'provider_reauthorization_required', stage: 'connection', message: /Reconnect Google/ } },
    { name: 'marked expired', connection: { status: 'expired' }, expect: { code: 'provider_reauthorization_required', stage: 'connection', message: /Reconnect Google/ } },
    { name: 'granted without the forms scope', connection: { scopes: ['openid', 'email'] }, expect: { code: 'provider_reauthorization_required', stage: 'connection', message: /Reconnect Google/ } },
    // The OAuth client settings are only needed to refresh, so a missing client id shows up here.
    { name: 'server without Google configured', env: providerEnv({ GOOGLE_OAUTH_CLIENT_ID: '' }), connection: { expiresInMs: -1000 }, expect: { code: 'provider_not_configured' } },
    { name: 'refresh token no longer works', connection: { expiresInMs: -1000 }, refresh: 'invalid_grant', expect: { code: 'provider_reauthorization_required', outcome: 'not_created' }, status: 'reauthorization_required' },
    { name: 'Google unreachable during refresh', connection: { expiresInMs: -1000 }, refresh: 'unavailable', expect: { code: 'provider_unavailable', retryable: true, outcome: 'not_created' } },
  ];
  for (const { name, env, connection, refresh, expect, status } of cases) {
    const world = createWorld(env ? { env } : undefined);
    if (connection) await world.connect('user-a', connection);
    if (refresh) world.refresh.mode = refresh;
    const error = await failureOf(createGoogleForm(world, SIMPLE));
    expectInfo(error.info, expect, name);
    assert.equal(world.fake.calls.length, 0, name);
    if (status) assert.equal((await world.store.getConnection('user-a', 'google')).status, status, name);
  }
});

test('a failure reading the connection is reported without leaking the reason', async () => {
  const world = await connectedWorld();
  const error = await failureOf(createWith(world, { getConnection: async () => { throw new Error('connect ECONNREFUSED postgresql://user:hunter2@db.internal/intake'); } }));
  expectInfo(error.info, { code: 'storage_unavailable', retryable: true });
  assert.equal(JSON.stringify(error.info).includes('hunter2'), false);
  assert.equal(world.fake.calls.length, 0);
});

test('a connection that belongs to someone else is refused even if the service returned it', async () => {
  const world = await connectedWorld();
  await world.connect('user-b');
  const stolen = await world.service.getAuthorizedConnection('user-b', 'google');
  const error = await failureOf(createWith(world, { getConnection: async () => stolen }));
  assert.equal(error.info.code, 'internal_error');
  assert.equal(world.fake.calls.length, 0, 'user-b\'s token was never used on user-a\'s behalf');
});

test('each user creates forms with their own connection only', async () => {
  const world = await connectedWorld();
  await world.connect('user-b');
  const noConnection = await failureOf(createGoogleForm(world, SIMPLE, 'user-c'));
  assert.equal(noConnection.info.code, 'provider_not_connected', 'other users\' connections do not help user-c');
  assert.equal(world.fake.calls.length, 0);

  const a = await createGoogleForm(world, SIMPLE, 'user-a');
  const b = await createGoogleForm(world, SIMPLE, 'user-b');
  assert.equal(a.externalAccountId, 'google-account-of-user-a');
  assert.equal(b.externalAccountId, 'google-account-of-user-b');
  const tokens = world.fake.calls.map(call => call.authorization);
  assert.deepEqual(tokens.slice(0, 3), Array(3).fill('Bearer ACCESS_TOKEN_OF_USER-A'));
  assert.deepEqual(tokens.slice(3), Array(3).fill('Bearer ACCESS_TOKEN_OF_USER-B'));
  assert.deepEqual([...new Set(world.lookups.map(([user]) => user))].sort(), ['user-a', 'user-b', 'user-c']);
  assert.ok(world.lookups.every(([, provider]) => provider === 'google'));
});

test('an expired access token is renewed by the existing connection service, once, and the new token is used', async () => {
  const world = createWorld();
  await world.connect('user-a', { expiresInMs: 10_000 });
  const created = await createGoogleForm(world, SIMPLE);
  assert.equal(world.refresh.calls.length, 1, 'exactly one refresh');
  assert.equal(world.refresh.calls[0].grantType, 'refresh_token');
  assert.equal(world.refresh.calls[0].refreshToken, 'REFRESH_TOKEN_OF_USER-A');
  assert.ok(world.fake.calls.length === 3 && world.fake.calls.every(call => call.authorization === `Bearer ${REFRESHED_TOKEN}`), 'Google only ever saw the refreshed token');
  assert.equal(created.published, true);

  await createGoogleForm(world, SIMPLE);
  assert.equal(world.refresh.calls.length, 1, 'the renewed token was stored, so no second refresh');
  assert.equal(world.fake.calls.at(-1).authorization, `Bearer ${REFRESHED_TOKEN}`);
  assertNoSecrets(world);
});

test('Google rejecting forms.create: nothing exists', async () => {
  const { world, error } = await failingAt('forms.create', { status: 400, googleStatus: 'INVALID_ARGUMENT', message: 'Invalid value at info.title' });
  expectInfo(error.info, { code: 'provider_rejected', stage: 'create', outcome: 'not_created', partialForm: undefined, message: /Nothing was created/ });
  assert.equal(world.fake.calls.length, 1);
  assert.equal(world.fake.forms.size, 0);
});

test('batchUpdate failing after forms.create leaves a form that is reported, logged and never published', async () => {
  const rawProviderMessage = 'bad request: applicant@example.test access_token=ACCESS_TOKEN_OF_USER-A ' + 'x'.repeat(600);
  const { world, error } = await failingAt('forms.batchUpdate', { status: 400, googleStatus: 'INVALID_ARGUMENT', message: rawProviderMessage });
  const google = world.fake.lastForm();
  expectInfo(error.info, {
    code: 'provider_rejected',
    stage: 'add_questions',
    outcome: 'partial',
    retryable: false,
    partialForm: { providerFormId: google.formId, editUrl: `https://docs.google.com/forms/d/${google.formId}/edit`, state: 'unpublished' },
    message: /partly built form exists in your Google account and is not published/,
    detail: undefined,
  });
  assert.equal(error.externalAccountId, 'google-account-of-user-a', 'server-side only, for ownership');
  assert.equal(JSON.stringify(error.info).includes('google-account-of-user-a'), false);
  assert.deepEqual(google.publishState, UNPUBLISHED, 'a half-built form is not live');
  assert.equal(world.fake.callsTo('forms.setPublishSettings').length, 0, 'never published after a failure');
  assert.equal(world.fake.callsTo('forms.batchUpdate').length, 1, 'not retried: batchUpdate is not idempotent');

  // Google's free-form message can carry user data or tokens; it never reaches the failure or the logs.
  assert.equal(JSON.stringify(error.info).includes(rawProviderMessage), false);
  assert.equal(JSON.stringify(world.logs).includes(rawProviderMessage), false);
  const failed = world.logs.find(entry => entry.event === 'form.create.provider_failed');
  expectInfo(failed, { requestId: 'req_test', stage: 'add_questions', operation: 'forms.batchUpdate', httpStatus: 400, googleStatus: 'INVALID_ARGUMENT', outcome: 'partial', formId: google.formId }, 'log');
  assertNoSecrets(world, error.info);
});

test('the routing step failing reports that the questions exist and only the logic is missing', async () => {
  const world = await connectedWorld();
  world.fake.failOn('forms.batchUpdate', { status: 500, googleStatus: 'INTERNAL', message: 'Internal error' }, 1);
  const error = await failureOf(createGoogleForm(world, ROUTED));
  expectInfo(error.info, { stage: 'configure_logic', outcome: 'partial', code: 'provider_error', message: /questions were added, but Google did not accept the conditional logic/ });
  const google = world.fake.lastForm();
  assert.equal(google.items.filter(item => item.questionItem).length, 4, 'all questions were created');
  assert.equal(JSON.stringify(google.items).includes('goTo'), false, 'and none of them routes');
  assert.equal(google.publishState.isPublished, false);
  assert.equal(world.fake.callsTo('forms.setPublishSettings').length, 0);
});

test('malformed section ids from Google stop the routing step without guessing', async () => {
  const { world, error } = await failingAt('forms.batchUpdate', { respond: { body: { replies: [] } } }, ROUTED);
  expectInfo(error.info, { stage: 'configure_logic', code: 'provider_error', outcome: 'partial' });
  assert.equal(world.fake.callsTo('forms.batchUpdate').length, 1, 'the second batch was never attempted with guessed ids');
});

test('a publish that fails, times out or answers "not published" leaves a partial, unpublished form', async () => {
  const cases = [
    ['refused', { status: 403, googleStatus: 'PERMISSION_DENIED', message: 'The caller does not have permission' }, { code: 'provider_permission_denied', outcome: 'partial', state: 'unpublished', message: /built, but Google did not publish it/ }],
    ['timed out', { timeout: true }, { code: 'provider_unavailable', state: 'publish_unconfirmed', message: /did not confirm whether it published the form/ }],
    ['answered not published', { respond: { body: { formId: 'x', publishSettings: { publishState: UNPUBLISHED } } } }, { code: 'provider_error', outcome: 'partial' }],
  ];
  for (const [name, failure, { state, ...expect }] of cases) {
    const { world, error } = await failingAt('forms.setPublishSettings', failure);
    expectInfo(error.info, { stage: 'publish', ...expect }, name);
    if (state) assert.equal(error.info.partialForm.state, state, name);
    if (name === 'refused') {
      assert.equal(world.fake.lastForm().items.length, 2, 'the content is complete');
      assert.equal(world.fake.lastForm().publishState.isPublished, false);
    }
  }
});

test('when Google does not confirm forms.create, the outcome is unknown and never retried', async () => {
  for (const failure of [{ timeout: true }, { network: true }, { status: 500, googleStatus: 'INTERNAL', message: 'oops' }, { applyThenDrop: true }]) {
    const { world, error } = await failingAt('forms.create', failure);
    // retryable must be false: retrying could create a duplicate; there is no form id to point at.
    expectInfo(error.info, { outcome: 'unknown', retryable: false, partialForm: undefined, message: /may or may not exist/ }, JSON.stringify(failure));
    assert.equal(world.fake.calls.length, 1, JSON.stringify(failure));
  }
});

test('Google error statuses become specific, human-readable, correctly classified failures', async () => {
  const cases = [
    [{ status: 429, googleStatus: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded', headers: { 'retry-after': '30' } }, 'provider_rate_limited', /limiting requests/],
    [{ status: 403, googleStatus: 'PERMISSION_DENIED', reason: 'SERVICE_DISABLED', message: 'Google Forms API has not been used in project' }, 'provider_permission_denied', /not enabled for the Google Cloud project/],
    [{ status: 403, googleStatus: 'PERMISSION_DENIED', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', message: 'Request had insufficient authentication scopes.' }, 'provider_reauthorization_required', /Reconnect Google/],
    [{ status: 403, googleStatus: 'PERMISSION_DENIED', message: 'The caller does not have permission' }, 'provider_permission_denied', /restrict Google Forms/],
    [{ status: 503, googleStatus: 'UNAVAILABLE', message: 'The service is currently unavailable.' }, 'provider_error', /temporary problem/],
    [{ timeout: true }, 'provider_unavailable', /too long to answer/],
    [{ network: true }, 'provider_unavailable', /could not be reached/],
  ];
  for (const [failure, code, message] of cases) {
    const { world, error } = await failingAt('forms.batchUpdate', failure);
    // A partly built form must not be retried blindly.
    expectInfo(error.info, { code, message, outcome: 'partial', retryable: false }, JSON.stringify(failure));
    assert.equal(world.fake.callsTo('forms.batchUpdate').length, 1, 'no automatic retry');
  }
  const { error } = await failingAt('forms.create', { status: 429, googleStatus: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' });
  expectInfo(error.info, { outcome: 'not_created', retryable: true }, 'before anything exists a rate limit is safe to retry');
});

test('the Google client rejects an oversized response before parsing it', async () => {
  const client = createGoogleFormsClient({ fetchImpl: async () => new Response('{}', { status: 200, headers: { 'content-length': '5000001' } }) });
  const error = await failureOf(client.createForm('server-only-access-token', { title: 'Test', documentTitle: 'Test', unpublished: true }));
  assert.ok(error instanceof GoogleFormsApiError);
  expectInfo(error.info, { kind: 'malformed_response', operation: 'forms.create' });
});

test('Google rejecting the token marks the connection for renewal, and the next attempt never reaches Google', async () => {
  const world = await connectedWorld();
  world.fake.revokeToken('ACCESS_TOKEN_OF_USER-A');
  const error = await failureOf(createGoogleForm(world, SIMPLE));
  expectInfo(error.info, { code: 'provider_reauthorization_required', outcome: 'not_created', message: /Reconnect Google/ });
  assert.deepEqual(world.rejections, [['user-a', 'google']]);
  assert.equal((await world.store.getConnection('user-a', 'google')).status, 'reauthorization_required');

  const before = world.fake.calls.length;
  const again = await failureOf(createGoogleForm(world, SIMPLE));
  expectInfo(again.info, { code: 'provider_reauthorization_required', stage: 'connection' });
  assert.equal(world.fake.calls.length, before, 'the service now refuses locally');
});

test('a failure while reporting a rejected token does not hide the real failure', async () => {
  const world = await connectedWorld();
  world.fake.revokeToken('ACCESS_TOKEN_OF_USER-A');
  const error = await failureOf(createWith(world, { reportAuthorizationRejected: async () => { throw new Error('store down'); } }));
  assert.equal(error.info.code, 'provider_reauthorization_required');
});

test('unexpected errors inside the adapter become internal errors with no stack or message leaked', async () => {
  const world = await connectedWorld();
  const client = { createForm: async () => { throw new TypeError('secret internals: postgresql://user:pw@host/db'); }, batchUpdate: async () => ({ replies: [] }), setPublishSettings: async () => PUBLISHED };
  const error = await failureOf(createWith(world, { client }));
  assert.equal(error.info.code, 'internal_error');
  assert.equal(JSON.stringify([error.info, world.logs]).includes('postgresql'), false);
});

test('the scope the adapter requires is the one the connect flow requests', () => {
  assert.deepEqual(providerDefinition('google', providerEnv()).requiredScopes, [FORMS_BODY_SCOPE]);
  assert.ok(providerDefinition('google', providerEnv()).scopes.includes(FORMS_BODY_SCOPE));
});

test('Microsoft has a slot but no creation: it refuses explicitly and touches nothing', async () => {
  const world = await connectedWorld();
  const providers = world.providers();
  assert.equal(providers.microsoft.id, 'microsoft');
  assert.equal(providers.microsoft.capabilities.createForm, false);
  assert.equal(providers.google.capabilities.createForm, true);
  assert.match(providers.microsoft.capabilities.note, /Microsoft Forms creation is not available yet/);
  const error = await failureOf(providers.microsoft.createForm('user-a', SIMPLE));
  expectInfo(error.info, { code: 'provider_not_supported', outcome: 'not_created' });
  assert.equal(world.fake.calls.length, 0);
  assert.equal(world.lookups.length, 0);
});

test('form ids and item ids are checked before they are used', () => {
  for (const good of ['1FAIpQLSfake', 'abcDEF123_-xyz', '1a2b3c4d5e6f7g8h9i0j']) assert.equal(isFormId(good), true, good);
  for (const bad of ['', 'short', '../../etc', 'a/b/c/d/e/f/g/h', 'form:batchUpdate', 'with space 12345', 'x'.repeat(300), null, undefined, 12345678, {}]) assert.equal(isFormId(bad), false, String(bad));
  assert.equal(createdItemId({ createItem: { itemId: '0a1b2c3d' } }), '0a1b2c3d');
  for (const bad of [null, undefined, {}, { createItem: {} }, { createItem: { itemId: '' } }, { createItem: { itemId: 'has space' } }, { createItem: { itemId: 'x'.repeat(65) } }, { createItem: { itemId: 42 } }, 'string']) {
    assert.equal(createdItemId(bad), null, JSON.stringify(bad));
  }
});

test('the client refuses a form id that fails the check without sending anything', async () => {
  const sent = [];
  const client = createGoogleFormsClient({ fetchImpl: async (...args) => { sent.push(args); return new Response('{}'); } });
  for (const id of ['../x', 'a/b', 'abc:def123456']) {
    await assert.rejects(client.batchUpdate('token', id, []), error => error instanceof GoogleFormsApiError && error.info.kind === 'malformed_response');
    await assert.rejects(client.setPublishSettings('token', id, PUBLISHED), GoogleFormsApiError);
  }
  assert.equal(sent.length, 0);
});

test('with no dependencies given, the adapter goes through the active provider service exactly as the server wires it', async () => {
  const world = await connectedWorld();
  useProviderService(world.service); // what src/server/index.ts does at startup
  const provider = createGoogleFormsProvider({ client: world.google.client });
  const create = userId => provider.createForm(userId, SIMPLE, { requestId: 'req_default', log: world.log });

  assert.equal((await create('user-a')).externalAccountId, 'google-account-of-user-a');
  assert.ok(world.fake.calls.length === 3 && world.fake.calls.every(call => call.authorization === 'Bearer ACCESS_TOKEN_OF_USER-A'));
  assert.equal((await failureOf(create('user-x'))).info.code, 'provider_not_connected', 'the default lookup is the real connection service');

  world.fake.revokeToken('ACCESS_TOKEN_OF_USER-A');
  assert.equal((await failureOf(create('user-a'))).info.code, 'provider_reauthorization_required');
  assert.equal((await world.store.getConnection('user-a', 'google')).status, 'reauthorization_required', 'and rejected tokens are reported through it');
});

test('the default client uses the global fetch, with the same hardening', async () => {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify({ formId: '1FAfakeFormIdabcdefghij', responderUri: 'https://docs.google.com/forms/d/e/x/viewform' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await createGoogleFormsClient().createForm('TOKEN_FOR_DEFAULT_CLIENT_TEST', { title: 'T', documentTitle: 'T', unpublished: true });
    assert.equal(result.formId, '1FAfakeFormIdabcdefghij');
    assert.equal(seen.length, 1);
    const [{ url, init }] = seen;
    assert.equal(url, 'https://forms.googleapis.com/v1/forms?unpublished=true');
    assert.deepEqual([init.redirect, init.method, init.headers.authorization], ['error', 'POST', 'Bearer TOKEN_FOR_DEFAULT_CLIENT_TEST']);
    assert.ok(init.signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = original;
  }
});

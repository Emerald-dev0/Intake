import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { createReleaseService } from '../src/modules/releases/service.ts';
import { createMemoryReleaseStore } from '../src/modules/releases/memory-store.ts';
import { createReleaseAdminRouter } from '../src/modules/releases/routes.ts';
import { createPublicReleaseRouter } from '../src/modules/releases/public-routes.ts';
import { handleGitHubWebhook, githubWebhookHandler } from '../src/modules/releases/webhooks.ts';
import { verifyGitHubSignature, parsePullRequestReference } from '../src/modules/releases/github.ts';
import { buildDraft, categoriesFromLabels } from '../src/modules/releases/drafting.ts';
import { buildShareCopy, buildShareCopyWithinLimit } from '../src/modules/releases/share.ts';
import { evaluateChecklist } from '../src/modules/releases/checklist.ts';

const ORIGIN = 'https://intake.test';
const SECRET = 'whsec_test';
const ADMIN = { id: 'admin-1', name: 'Operator', email: 'operator@intake.test' };
const READY_BODY = '## What changed\nThe changelog grew a page of its own.\n\n## Why it matters\nEvery release can now be linked.';
const MANUAL_CHECKS = ['tests', 'typecheck', 'migrations', 'documentation', 'claims', 'preview'];

const sign = (body, secret) => `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;

const releaseRecord = (overrides = {}) => ({
  id: 'rel-1', slug: 'a-release', title: 'A release', summary: 'A summary.', body: READY_BODY,
  categories: ['feature'], status: 'draft', releaseDate: '2026-10-29', links: [], heroImageUrl: null,
  shareText: null, authorUserId: 'admin-1', authorName: 'Operator', authorEmail: 'operator@intake.test',
  approvedByUserId: null, approvedAt: null, publishedAt: null, publishedByUserId: null,
  createdAt: new Date('2026-10-29T10:00:00Z'), updatedAt: new Date('2026-10-29T10:00:00Z'),
  ...overrides,
});

const openServers = [];
after(() => { for (const server of openServers) server.close(); });

async function boot(options = {}) {
  const store = options.store ?? createMemoryReleaseStore();
  const service = createReleaseService({ store, now: () => new Date('2026-10-29T12:00:00Z') });
  const app = express();
  app.use('/api/admin/releases', (req, _res, next) => { req.res.locals.admin = ADMIN; next(); },
    createReleaseAdminRouter({ service, publicOrigin: ORIGIN, github: options.github, env: {} }));
  app.use(createPublicReleaseRouter({ store }));
  app.post('/api/webhooks/github', githubWebhookHandler({ store, service, secret: SECRET, autoPublish: false, onError: options.onError }));
  const server = createServer(app);
  openServers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, body, extraHeaders = {}) {
    // A string body is sent verbatim: the webhook signs raw bytes, not a re-encoded object.
    const init = { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extraHeaders } };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(base + path, init);
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* empty body */ }
    return { status: response.status, json, text };
  }
  const act = (id, action) => call('POST', `/api/admin/releases/${id}/state`, { action });
  async function createApproved(fields, { sources = [] } = {}) {
    const created = await call('POST', '/api/admin/releases', { categories: ['feature'], body: READY_BODY, ...fields });
    const id = created.json.release.id;
    for (const source of sources) await call('POST', `/api/admin/releases/${id}/sources`, source);
    await act(id, 'submit');
    await act(id, 'approve');
    return { id, created };
  }
  async function confirmChecklist(id, { deployment = true, note = 'Checked.' } = {}) {
    for (const key of MANUAL_CHECKS) await call('POST', `/api/admin/releases/${id}/checklist`, { key, decision: 'confirmed', ...(note ? { note } : {}) });
    if (deployment) await call('POST', `/api/admin/releases/${id}/checklist`, { key: 'deployment', decision: 'not_applicable', note: 'None.' });
  }
  return { store, service, call, act, createApproved, confirmChecklist };
}

test('a release walks draft → review → approved → published, and the checklist gates the last step', async () => {
  const { call, act, confirmChecklist } = await boot();
  const created = await call('POST', '/api/admin/releases', {
    title: 'Every release has a page', summary: 'The changelog is no longer one long list.',
    body: READY_BODY, categories: ['improvement'], releaseDate: '2026-10-29',
  });
  assert.equal(created.status, 201);
  const id = created.json.release.id;
  assert.equal(created.json.release.status, 'draft');
  assert.equal(created.json.release.slug, 'every-release-has-a-page');

  assert.equal((await call('GET', '/api/releases')).json.releases.length, 0, 'a draft is not listed');
  assert.equal((await call('GET', '/api/releases/every-release-has-a-page')).status, 404, 'a draft slug is not discoverable');
  assert.equal((await act(id, 'publish')).status, 409, 'a draft cannot jump straight to published');

  await act(id, 'submit');
  await act(id, 'approve');
  const blocked = await act(id, 'publish');
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.error, 'checklist_incomplete');
  assert.ok(blocked.json.blockers.length > 0, 'the blockers are named');

  await confirmChecklist(id);
  const published = await act(id, 'publish');
  assert.equal(published.status, 200);
  assert.equal(published.json.release.status, 'published');
  assert.ok(published.json.release.publishedAt, 'the publication time is recorded');

  const visible = await call('GET', '/api/releases/every-release-has-a-page');
  assert.equal(visible.status, 200);
  assert.equal(visible.json.release.title, 'Every release has a page');
  assert.equal((await call('GET', '/api/releases')).json.releases.length, 1);

  const actions = (await call('GET', `/api/admin/releases/${id}`)).json.audit.map(entry => entry.action);
  for (const action of ['created', 'submitted', 'approved', 'published']) assert.ok(actions.includes(action), `${action} is audited`);
});

test('a published release keeps its permanent slug, and a correction does not change it', async () => {
  const { call, act, createApproved, confirmChecklist } = await boot();
  const { id } = await createApproved({ title: 'Typeform joins Google Forms', summary: 'Create a form in Google Forms or Typeform.' });
  await confirmChecklist(id);
  await act(id, 'publish');

  const renamed = await call('PUT', `/api/admin/releases/${id}`, { slug: 'typeform-joins-google-forms-v2' });
  assert.equal(renamed.status, 409);
  assert.equal(renamed.json.error, 'slug_locked');

  const summary = 'Create a form in Google Forms or Typeform, from one description.';
  const corrected = await call('PUT', `/api/admin/releases/${id}`, { summary });
  assert.equal(corrected.status, 200);
  assert.equal(corrected.json.release.slug, 'typeform-joins-google-forms');

  // The console sends the whole form, slug included; an unchanged slug must not fail the save.
  const resaved = await call('PUT', `/api/admin/releases/${id}`, { slug: 'typeform-joins-google-forms', summary });
  assert.equal(resaved.status, 200);
  assert.equal(resaved.json.release.slug, 'typeform-joins-google-forms');
  assert.equal((await call('GET', '/api/releases/typeform-joins-google-forms')).json.release.summary, summary);
});

test('a linked deployment that has not succeeded blocks publication, and a failed one says so', async () => {
  const { store, service, act, createApproved, confirmChecklist } = await boot();
  const { id } = await createApproved(
    { title: 'A release with a deployment', summary: 'The release waits for production.' },
    { sources: [{ kind: 'deployment', ref: 'main' }] },
  );
  await confirmChecklist(id, { deployment: false, note: null });
  const deploymentDetail = response => response.json.blockers.find(item => item.key === 'deployment')?.detail;

  const blocked = await act(id, 'publish');
  assert.equal(blocked.status, 409, 'an unobserved deployment is not a successful deployment');
  assert.match(deploymentDetail(blocked), /no observed status|unknown/i);

  const [source] = await store.listSources(id);
  await service.updateSource(ADMIN, id, source.id, { deploymentState: 'failure', deploymentEnvironment: 'production' });
  const failed = await act(id, 'publish');
  assert.equal(failed.status, 409);
  assert.match(deploymentDetail(failed), /failure/i, 'a failed deployment is reported as a failure, not an unknown');

  await service.updateSource(ADMIN, id, source.id, { deploymentState: 'success', deploymentEnvironment: 'production' });
  assert.equal((await act(id, 'publish')).status, 200);
});

test('release notes that still contain a TODO marker are refused', async () => {
  const { act, createApproved, confirmChecklist } = await boot();
  const { id } = await createApproved({ title: 'A draft with a placeholder', summary: 'The notes are not finished.', body: '## What changed\nTODO: write this section before publishing.' });
  await confirmChecklist(id);
  const blocked = await act(id, 'publish');
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.blockers.find(item => item.key === 'content')?.detail ?? '', /TODO/);
});

test('invalid slugs and categories are refused with field errors', async () => {
  const { call } = await boot();
  const cases = [
    [{ slug: 'Not A Slug', categories: ['feature'] }, 'slug'],
    [{ categories: ['marketing'] }, 'categories'],
    [{ categories: [] }, null],
  ];
  for (const [fields, field] of cases) {
    const response = await call('POST', '/api/admin/releases', { title: 'A release', summary: 'x'.repeat(20), ...fields });
    assert.equal(response.status, 400, JSON.stringify(fields));
    if (field) assert.ok(response.json.fieldErrors[field], `${field} is named`);
  }
});

test('the checklist tells the truth: manual checks are unconfirmed until a person confirms them', () => {
  const byKey = Object.fromEntries(evaluateChecklist({ release: releaseRecord(), sources: [], decisions: [] }).map(item => [item.key, item]));
  assert.deepEqual([byKey.tests.status, byKey.tests.kind], ['unconfirmed', 'manual']);
  assert.deepEqual([byKey.deployment.status, byKey.deployment.kind], ['unknown', 'automatic']);
  assert.equal(byKey.approval.status, 'blocked');
  assert.equal(byKey.content.status, 'verified');
});

test('a GitHub webhook delivery is applied once, and a repeat is acknowledged and ignored', async () => {
  const { store, service } = await boot();
  await store.create({ release: releaseRecord({ id: 'rel-2', slug: 'linked-release' }) });
  await store.addSource({
    id: 'src-1', releaseId: 'rel-2', kind: 'pull_request', provider: 'github', externalId: '21',
    url: 'https://github.com/Emerald-dev0/Intake/pull/21', title: 'Original title', detail: null, labels: [],
    state: 'open', deploymentState: null, deploymentEnvironment: null, deploymentRef: null, deploymentSha: null,
    createdAt: new Date(), updatedAt: new Date(),
  });
  const body = JSON.stringify({
    action: 'closed',
    pull_request: { number: 21, title: 'Renamed pull request', body: 'Body', state: 'closed', merged: true, html_url: 'https://github.com/Emerald-dev0/Intake/pull/21', labels: [{ name: 'release:feature' }] },
  });
  const deliver = () => handleGitHubWebhook({ store, service, secret: SECRET, autoPublish: false }, body,
    { event: 'pull_request', delivery: 'delivery-1', signature: sign(body, SECRET) });

  const first = await deliver();
  assert.equal(first.status, 200);
  assert.equal(first.body.duplicate, undefined);
  const [source] = await store.listSources('rel-2');
  assert.equal(source.title, 'Renamed pull request');
  assert.equal(source.state, 'merged');

  const second = await deliver();
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.deepEqual(store.deliveries(), ['delivery-1']);
});

test('a webhook with a bad signature or no configured secret is refused', async () => {
  const { store, service } = await boot();
  const body = JSON.stringify({ action: 'closed' });
  const cases = [
    ['bad signature', SECRET, 'sha256=deadbeef', 401],
    ['no signature', SECRET, undefined, 401],
    ['no configured secret', null, sign(body, SECRET), 503],
  ];
  for (const [label, secret, signature, status] of cases) {
    const response = await handleGitHubWebhook({ store, service, secret, autoPublish: false }, body, { event: 'pull_request', delivery: `d-${label}`, signature });
    assert.equal(response.status, status, label);
  }
});

test('the GitHub signature scheme is the documented one, and pull request references parse', () => {
  const body = '{"zen":"Keep it logically awesome."}';
  assert.equal(verifyGitHubSignature(body, sign(body, 'secret'), 'secret'), true);
  assert.equal(verifyGitHubSignature(body, sign(body, 'other'), 'secret'), false);
  assert.equal(verifyGitHubSignature(body, undefined, 'secret'), false);
  assert.equal(verifyGitHubSignature(body, sign(body, 'secret'), null), false);
  for (const [input, expected] of [['#21', 21], ['21', 21], ['https://github.com/Emerald-dev0/Intake/pull/21', 21], ['not a reference', null]]) {
    assert.equal(parsePullRequestReference(input), expected, input);
  }
});

test('a draft is written from the pull request, classified by its release labels, and marked unfinished', () => {
  const draft = buildDraft({
    number: 21, title: 'Add a permanent page for every release', body: 'Each release gets its own URL.\n\n## What changed\nPages exist now.',
    state: 'closed', merged: true, mergedAt: null, htmlUrl: 'https://github.com/Emerald-dev0/Intake/pull/21',
    author: 'emerald', labels: ['release:feature', 'release:security'], headSha: 'abc1234', baseRef: 'main',
    createdAt: null, changedFiles: 3, additions: 40, deletions: 2, files: ['src/a.ts', 'src/b.ts'],
  });
  assert.equal(draft.title, 'Add a permanent page for every release');
  assert.deepEqual(draft.categories, ['feature', 'security']);
  assert.match(draft.classification, /release:feature/);
  assert.match(draft.summary, /Each release gets its own URL/);
  assert.match(draft.body, /## What changed\nPages exist now\./, 'sections the pull request already wrote are kept');
  assert.match(draft.body, /## Why it matters\nTODO/, 'missing sections are marked as unfinished');
  assert.ok(draft.context.some(line => line.includes('#21')), 'the draft records what it was built from');

  const unlabelled = categoriesFromLabels(['chore']);
  assert.deepEqual(unlabelled.categories, ['improvement']);
  assert.match(unlabelled.note, /No release:/);
});

test('the share copy carries the permanent link and stays inside a single post', () => {
  const copy = buildShareCopy({ title: 'Every release has a page', summary: 'Every release now has a permanent link you can share. It never changes.', url: 'https://intake.test/changelog/every-release-has-a-page' });
  assert.match(copy.text, /https:\/\/intake\.test\/changelog\/every-release-has-a-page/);
  assert.match(copy.text, /Every release has a page/);
  assert.equal(copy.withinLimit, true);

  const long = buildShareCopyWithinLimit({ title: 'A very long release title that eats most of the room in a post', summary: 'x'.repeat(400), url: 'https://intake.test/changelog/a-very-long-release-title' });
  assert.equal(long.withinLimit, true);
  assert.match(long.text, /https:\/\/intake\.test\/changelog\/a-very-long-release-title/);
});

test('the share endpoint refuses to invent copy for a release that does not exist', async () => {
  const { call } = await boot();
  assert.equal((await call('POST', '/api/admin/releases/rel-missing/share', {})).status, 404);
});

test('the webhook answers even when the store fails, instead of leaving GitHub waiting', async () => {
  const errors = [];
  // What a missing migration looks like: the delivery id cannot be recorded.
  const store = { ...createMemoryReleaseStore(), recordWebhookDelivery: async () => { throw new Error('relation "release_webhook_event" does not exist'); } };
  const { call } = await boot({ store, onError: (label, error) => errors.push([label, error]) });
  const body = JSON.stringify({ action: 'closed', pull_request: { number: 21, title: 'A pull request', body: '', state: 'closed', merged: true, labels: [] } });
  const response = await call('POST', '/api/webhooks/github', body, {
    'x-github-event': 'pull_request', 'x-github-delivery': 'delivery-fail', 'x-hub-signature-256': sign(body, SECRET),
  });
  assert.equal(response.status, 500);
  assert.equal(response.json.ok, false);
  assert.equal(errors.length, 1, 'the failure is logged, not swallowed');
  assert.match(errors[0][0], /webhook/i);
});

test('the migration creates no index expression PostgreSQL would refuse', async () => {
  const sql = await readFile('db/migrations/022_release_manager.sql', 'utf8');
  const statements = [...sql.matchAll(/CREATE INDEX[^;]+;/gi)].map(match => match[0]);
  assert.ok(statements.length >= 5, 'the migration creates the release indexes');
  for (const statement of statements) {
    // date -> timestamptz casts are STABLE, and PostgreSQL refuses non-IMMUTABLE index expressions.
    if (/release_date/.test(statement) && /published_at/.test(statement)) {
      assert.match(statement, /published_at AT TIME ZONE 'UTC'/, 'timestamptz is normalised to UTC before the cast');
    }
  }
});

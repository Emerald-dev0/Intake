import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createDevRouter } from '../src/modules/dev/routes.ts';
import { DevService } from '../src/modules/dev/service.ts';
import { createMemoryDevStore } from '../src/modules/dev/memory-store.ts';
import { emptyDefinition } from '../src/modules/dev/validation.ts';

let store;
const OWNER = 'user_owner';
const STRANGER = 'user_stranger';
const ONE_FIELD = label => ({ definition: { ...emptyDefinition(), fields: [{ id: 'a', type: 'short_text', label }] } });

/** Each call gets a router signed in as `userId` (or signed out), sharing one store. */
async function call(path, { method = 'GET', body, userId = OWNER } = {}) {
  const service = new DevService({ store, now: () => new Date('2026-10-29T00:00:00.000Z') });
  const app = express();
  app.use('/api/dev', createDevRouter({ service, store, getSession: async () => (userId ? { id: userId, email: `${userId}@example.com`, name: 'Test' } : null) }));
  const local = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  const response = await fetch(`http://127.0.0.1:${local.address().port}/api/dev${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  await new Promise(resolve => local.close(resolve));
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: response.status, body: json };
}

/** A project of the owner's with one form, optionally given a field and published. */
async function makeForm(projectName, formName, { publish = false } = {}) {
  const project = (await call('/projects', { method: 'POST', body: { name: projectName } })).body.project;
  const created = await call(`/projects/${project.id}/forms`, { method: 'POST', body: { name: formName } });
  const form = created.body.form;
  if (publish) {
    await call(`/forms/${form.id}/definition`, { method: 'PUT', body: ONE_FIELD('First') });
    await call(`/forms/${form.id}/publish`, { method: 'POST' });
  }
  return { project, form, created };
}

before(() => { store = createMemoryDevStore(); });

test('a signed-out caller is told to sign in', async () => {
  const response = await call('/projects', { userId: null });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'not_authenticated');
});

test('a project can be created, listed and found again', async () => {
  const created = await call('/projects', { method: 'POST', body: { name: 'Checkout app' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.project.name, 'Checkout app');
  assert.equal(created.body.project.slug, 'checkout-app', 'the address is derived from the name');
  assert.ok((await call('/projects')).body.projects.some(project => project.name === 'Checkout app'));
  const found = await call(`/projects/${created.body.project.id}`);
  assert.equal(found.status, 200);
  assert.equal(found.body.project.id, created.body.project.id);
});

test('a stranger cannot see, read, edit, publish or delete somebody else’s project or form', async () => {
  const { project, form } = await makeForm('Private thing', 'Guarded form');
  const attempts = [
    [`/projects/${project.id}`, {}],
    [`/forms/${form.id}`, {}],
    [`/forms/${form.id}/definition`, { method: 'PUT', body: { definition: emptyDefinition() } }],
    [`/forms/${form.id}/publish`, { method: 'POST' }],
    [`/forms/${form.id}`, { method: 'DELETE', body: { confirm: form.slug } }],
  ];
  for (const [path, options] of attempts) {
    const response = await call(path, { ...options, userId: STRANGER });
    assert.equal(response.status, 404, `${options.method ?? 'GET'} ${path} does not confirm the form exists`);
  }
  assert.ok(!(await call('/projects', { userId: STRANGER })).body.projects.some(entry => entry.name === 'Private thing'));
  assert.equal((await call(`/forms/${form.id}`)).status, 200, 'the owner still has it');
});

test('a form starts as a draft with one editable version and nothing published', async () => {
  const { created } = await makeForm('Signup flow', 'Waitlist');
  assert.equal(created.status, 201);
  assert.equal(created.body.form.status, 'draft');
  assert.equal(created.body.form.slug, 'waitlist');
  assert.equal(created.body.versions.length, 1);
  assert.equal(created.body.draftVersion.version, 1);
  assert.equal(created.body.publishedVersion, null);
});

test('a definition is checked on the server, and an empty form cannot be published', async () => {
  const { form } = await makeForm('Validation', 'Contact');
  const empty = await call(`/forms/${form.id}/publish`, { method: 'POST' });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error, 'invalid_definition');

  const bad = await call(`/forms/${form.id}/definition`, {
    method: 'PUT',
    body: { definition: { fields: [{ id: 'a', type: 'short_text', label: '' }], theme: { primary: 'not-a-colour' } } },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_definition');
  assert.deepEqual(['fields.0.label', 'theme.primary'].filter(path => bad.body.fieldErrors.some(error => error.path === path)), ['fields.0.label', 'theme.primary']);

  const good = await call(`/forms/${form.id}/definition`, {
    method: 'PUT',
    body: {
      definition: {
        fields: [
          { id: 'name', type: 'short_text', label: 'Your name', required: true },
          { id: 'email', type: 'email', label: 'Email', required: true },
          { id: 'size', type: 'dropdown', label: 'Team size', options: ['1-10', '11-50'] },
        ],
        theme: { mode: 'dark', primary: '#ff5a1f', background: '#101210', text: '#f2efe6', border: '#333', radius: 12 },
      },
    },
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.draftVersion.definition.fields.length, 3);
  assert.equal(good.body.draftVersion.definition.theme.mode, 'dark');
});

test('publishing freezes a version, and editing opens a new one without touching what is live', async () => {
  const { form } = await makeForm('Freezing', 'Feedback');
  await call(`/forms/${form.id}/definition`, { method: 'PUT', body: ONE_FIELD('First') });
  const published = await call(`/forms/${form.id}/publish`, { method: 'POST' });
  assert.equal(published.status, 200);
  assert.equal(published.body.form.status, 'published');
  assert.equal(published.body.publishedVersion.version, 1);
  assert.equal(published.body.publishedVersion.state, 'published');

  const edited = await call(`/forms/${form.id}/definition`, { method: 'PUT', body: ONE_FIELD('Second') });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.publishedVersion.version, 1);
  assert.equal(edited.body.publishedVersion.definition.fields[0].label, 'First');
  assert.equal(edited.body.draftVersion.version, 2);
});

test('the lifecycle is enforced on the server', async () => {
  const { form } = await makeForm('Lifecycle', 'State', { publish: true });
  const act = action => call(`/forms/${form.id}/state`, { method: 'POST', body: { action } });
  for (const [action, status] of [['pause', 'paused'], ['resume', 'published'], ['close', 'closed'], ['reopen', 'published'], ['pause', 'paused']]) {
    const response = await act(action);
    assert.equal(response.status, 200, action);
    assert.equal(response.body.form.status, status, action);
  }
  const doublePause = await act('pause');
  assert.equal(doublePause.status, 409, 'a move that makes no sense is refused, not ignored');
  assert.equal(doublePause.body.error, 'invalid_transition');
  const unknown = await act('teleport');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, 'invalid_action');
});

test('a live form cannot be deleted by accident', async () => {
  const { form } = await makeForm('Deleting', 'Stay', { publish: true });
  const refused = await call(`/forms/${form.id}`, { method: 'DELETE', body: { confirm: form.slug } });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'form_live');
});

test('deleting a form needs its address, and then it is really gone', async () => {
  const { project, form } = await makeForm('Removal', 'Goes');
  const wrong = await call(`/forms/${form.id}`, { method: 'DELETE', body: { confirm: 'not-the-address' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'confirmation_required');
  assert.equal((await call(`/forms/${form.id}`, { method: 'DELETE', body: {} })).status, 400);

  const gone = await call(`/forms/${form.id}`, { method: 'DELETE', body: { confirm: form.slug } });
  assert.equal(gone.status, 200);
  assert.equal(gone.body.deleted, true);
  assert.equal((await call(`/forms/${form.id}`)).status, 404);
  const list = await call(`/projects/${project.id}`);
  assert.equal((list.body.forms ?? []).filter(entry => entry.id === form.id).length, 0);
});

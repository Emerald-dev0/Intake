import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createFormsRouter } from '../src/modules/forms/routes.ts';
import { ORIGIN, createWorld, form, shortText } from './helpers/forms-harness.mjs';

const SIMPLE = form([shortText('name', { title: 'Full name', required: true })], { title: 'Project Registration' });
const ADA = { id: 'user-a', email: 'a@intake.test', name: 'Ada' };
const BEA = { id: 'user-b', email: 'b@intake.test', name: 'Bea' };

async function withLibraryServer(run) {
  const world = createWorld();
  const { engine } = world.engine();
  const users = { current: ADA };
  const app = express();
  app.use('/api/forms', createFormsRouter({ engine, getSession: async () => users.current, env: world.env, log: world.log }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/forms`;

  async function call(method, body, { path = '', origin = ORIGIN } = {}) {
    const mutating = method === 'POST' || method === 'DELETE';
    const response = await fetch(base + path, {
      method,
      headers: mutating ? { 'content-type': 'application/json', origin } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, json, text };
  }

  const ctx = {
    world,
    users,
    call,
    post: (path, body = {}, options) => call('POST', body, { path, ...options }),
    get: (path = '') => call('GET', undefined, { path }),
    delete: path => call('DELETE', undefined, { path }),
    async create(specification = SIMPLE) {
      const created = await call('POST', { provider: 'google', specification });
      assert.equal(created.status, 201, created.text);
      return created.json.form;
    },
  };
  await world.connect('user-a');
  try {
    return await run(ctx);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('the library lists only the signed-in user\'s forms, with their metadata', () =>
  withLibraryServer(async app => {
    await app.world.connect('user-b');
    const formA = await app.create();
    app.users.current = BEA;
    await app.create(form([shortText('q', { title: 'Q' })], { title: 'User B Form' }));
    const listB = await app.get('/library');
    assert.equal(listB.status, 200);
    assert.deepEqual(listB.json.forms.map(f => f.title), ['User B Form']);

    app.users.current = ADA;
    const listA = await app.get('/library');
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.json.forms.map(f => [f.id, f.title, f.source]), [[formA.id, 'Project Registration', 'created']]);
    assert.ok(listA.json.forms[0].createdAt);
  }));

test('the library searches by query and filters by archive status; archive and unarchive round-trip', () =>
  withLibraryServer(async app => {
    await app.create(form([shortText('name', { title: 'Name' })], { title: 'Conference Registration' }));
    const second = await app.create(form([shortText('feedback', { title: 'Feedback' })], { title: 'Feedback Survey' }));

    const search = await app.get('/library?query=Conference');
    assert.equal(search.status, 200);
    assert.deepEqual(search.json.forms.map(f => f.title), ['Conference Registration']);

    const archived = await app.post(`/library/${second.id}/archive`);
    assert.equal(archived.status, 200);
    assert.equal(archived.json.archived, true);
    assert.deepEqual((await app.get('/library')).json.forms.map(f => f.title), ['Conference Registration'], 'archived forms are hidden by default');
    assert.deepEqual((await app.get('/library?archived=true')).json.forms.map(f => f.id), [second.id]);

    const restored = await app.post(`/library/${second.id}/unarchive`);
    assert.equal(restored.status, 200);
    assert.equal(restored.json.archived, false);
    assert.equal((await app.get('/library')).json.forms.length, 2);
  }));

test('a user cannot inspect, archive or remove another user\'s form', () =>
  withLibraryServer(async app => {
    await app.world.connect('user-b');
    const formA = await app.create();
    app.users.current = BEA;
    assert.equal((await app.get(`/library/${formA.id}`)).status, 404, 'inspect');
    assert.equal((await app.post(`/library/${formA.id}/archive`)).status, 400, 'archive');
    assert.equal((await app.delete(`/library/${formA.id}`)).status, 400, 'remove');

    app.users.current = ADA;
    const record = await app.get(`/library/${formA.id}`);
    assert.equal(record.status, 200);
    assert.equal(record.json.form.id, formA.id);
  }));

test('cross-site archive and delete are rejected with 403', () =>
  withLibraryServer(async app => {
    const created = await app.create();
    for (const [method, path] of [['POST', `/library/${created.id}/archive`], ['DELETE', `/library/${created.id}`]]) {
      assert.equal((await app.call(method, {}, { path, origin: 'https://evil.example' })).status, 403, method);
    }
  }));

test('removing a form from the library never deletes the Google Form', () =>
  withLibraryServer(async app => {
    const created = await app.create();
    assert.ok(app.world.fake.forms.has(created.providerFormId), 'form exists in provider');
    const removed = await app.delete(`/library/${created.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.json.ok, true);
    assert.equal(removed.json.removed, true);
    assert.match(removed.json.message, /remains in your Google account/);
    assert.equal((await app.get('/library')).json.forms.length, 0);
    assert.ok(app.world.fake.forms.has(created.providerFormId), 'provider form was NOT deleted');
  }));

test('refresh checks the live form and saves its new title', () =>
  withLibraryServer(async app => {
    const created = await app.create();
    app.world.fake.forms.get(created.providerFormId).info.title = 'Renamed in Google Forms';
    const refreshed = await app.post(`/library/${created.id}/refresh`);
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.ok, true);
    assert.equal(refreshed.json.status, 'accessible');
    assert.equal(refreshed.json.form.title, 'Renamed in Google Forms');
    assert.ok(refreshed.json.form.lastSyncedAt);
    assert.equal((await app.get(`/library/${created.id}`)).json.form.title, 'Renamed in Google Forms');
  }));

test('refresh tells a missing form from an unreachable Google, and never deletes the local record', () =>
  withLibraryServer(async app => {
    const created = await app.create();
    const check = async (status, error) => {
      const response = await app.post(`/library/${created.id}/refresh`);
      assert.equal(response.status, 200);
      assert.equal(response.json.ok, false);
      assert.equal(response.json.status, status);
      assert.match(response.json.error, error);
      assert.equal((await app.get(`/library/${created.id}`)).status, 200, `the local record survives a ${status} form`);
    };
    app.world.fake.forms.delete(created.providerFormId);
    await check('missing', /could not find this form/);
    app.world.fake.forms.set(created.providerFormId, { info: { title: 'Test' }, items: [], revisionId: '1' });
    app.world.fake.failOn('forms.get', { status: 503, googleStatus: 'UNAVAILABLE', message: 'Backend error' });
    await check('unavailable', /temporarily unreachable/);
  }));

test('importing an existing Google Form works once; a second import returns the same record', () =>
  withLibraryServer(async app => {
    const externalId = '1FAfakeExternalForm1234567890';
    app.world.fake.forms.set(externalId, { formId: externalId, info: { title: 'Existing Research Survey', description: 'Faculty research survey' }, items: [], revisionId: 'rev1' });
    const url = `https://docs.google.com/forms/d/${externalId}/edit`;
    const first = await app.post('/library/import', { url });
    assert.equal(first.status, 201);
    assert.deepEqual([first.json.form.title, first.json.form.source, first.json.alreadyExists], ['Existing Research Survey', 'imported', false]);

    const again = await app.post('/library/import', { url });
    assert.equal(again.status, 200);
    assert.equal(again.json.alreadyExists, true);
    assert.equal(again.json.form.id, first.json.form.id);
    assert.deepEqual((await app.get('/library?source=imported')).json.forms.map(f => f.id), [first.json.form.id]);
  }));

test('import rejects anything that is not a Google Forms edit URL, shortlinks included', () =>
  withLibraryServer(async app => {
    for (const bad of ['not a url', 'https://example.com/form', 'https://forms.gle/shortLink', '']) {
      const response = await app.post('/library/import', { url: bad });
      assert.equal(response.status, 400, bad);
      assert.match(response.json.error, /Google Forms (?:edit )?URL/i);
    }
  }));

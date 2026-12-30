/**
 * Who may set up a spreadsheet sync, and what turning it off does. Creating a spreadsheet writes
 * into somebody's Drive, so the form, the plan and the Google grant all have to allow it. Switching
 * it off must work in every state, including when Google access has lapsed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createSheetsRouter } from '../src/modules/forms/sheets/routes.ts';
import { connection, createFakeSheets, createMemorySyncStore, FORM, sheetsError, FORMS_SCOPE } from './helpers/sheets-harness.mjs';

const SHEETS_PATH = `/api/forms/${FORM.id}/sheets`;

async function withWorld(options, fn) {
  const sheets = createFakeSheets();
  const store = options.store ?? createMemorySyncStore();
  const calls = { create: 0 };
  const deps = {
    getSession: async () => (options.signedIn === false ? null : { id: 'user-a', email: 'a@intake.test', name: 'Ada' }),
    getForm: async (_userId, id) => {
      if (options.foreignForm) return { ok: false };
      if (options.otherProvider) return { ok: true, form: { ...FORM, provider: 'typeform' } };
      return id === FORM.id ? { ok: true, form: FORM } : { ok: false };
    },
    entitlement: async () => options.entitlement ?? { plan: 'pro', subscriptionStatus: 'active' },
    getConnection: async () => options.connection ?? connection(),
    syncs: store,
    google: {
      async getForm() {
        if (options.failQuestions) throw sheetsError(500);
        return { items: [
          { kind: 'question', questionId: 'q1', title: 'What is your name?' },
          { kind: 'question', questionId: 'q2', title: 'Anything else?' },
          { kind: 'section', title: 'Thanks' },
        ] };
      },
    },
    sheets: {
      ...sheets.client,
      async createSpreadsheet(token, input) {
        calls.create += 1;
        if (options.failCreate) throw sheetsError(403);
        return sheets.client.createSpreadsheet(token, input);
      },
      async writeHeader(...args) {
        if (options.failHeader) throw sheetsError(503);
        return sheets.client.writeHeader(...args);
      },
    },
    abuseLimiter: options.abuseLimiter,
    env: { BETTER_AUTH_URL: 'http://localhost:5173' },
  };
  const app = express();
  app.use('/api/forms', createSheetsRouter(deps));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({
      store, sheets, calls,
      get: (path = SHEETS_PATH) => fetch(`${base}${path}`),
      post: (path = SHEETS_PATH) => fetch(`${base}${path}`, { method: 'POST', headers: { origin: 'http://localhost:5173' } }),
      del: (path = SHEETS_PATH) => fetch(`${base}${path}`, { method: 'DELETE', headers: { origin: 'http://localhost:5173' } }),
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function storeWith(overrides) {
  const store = createMemorySyncStore();
  store.records.set('fss_1', {
    id: 'fss_1', formId: FORM.id, userId: 'user-a',
    spreadsheetId: 'SHEET_ID_1234567890abcdef',
    spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/SHEET_ID_1234567890abcdef/edit',
    sheetTitle: 'Responses', headerSignature: '[]', enabled: true, cursorLastSubmitted: null, syncedCount: 0,
    lastSyncedAt: new Date('2026-11-06T10:00:00.000Z'), lastErrorCode: null, lastErrorAt: null, attempt: 0,
    nextSyncAt: new Date('2026-11-06T12:05:00.000Z'), lockedUntil: null, runId: null,
    createdAt: new Date('2026-11-06T09:00:00.000Z'), updatedAt: new Date('2026-11-06T09:00:00.000Z'),
    ...overrides,
  });
  return store;
}

const REVOKED = { ok: false, provider: 'google', reason: 'revoked' };

test('setting up a sync is refused, with nothing created, when any gate fails', async () => {
  const cases = [
    ['signed out', { signedIn: false }, 401],
    ['someone else’s form, without admitting it exists', { foreignForm: true }, 404],
    ['not a Google Form', { otherProvider: true }, 404],
    ['not on Pro', { entitlement: { plan: 'free', subscriptionStatus: 'none' } }, 403, 'pro_required'],
    ['a lapsed Google connection', { connection: { ok: false, provider: 'google', reason: 'expired' } }, 403, 'reauthorization_required'],
    ['no spreadsheet permission', { connection: connection({ scopes: ['openid', 'email', FORMS_SCOPE] }) }, 403, 'sheets_scope_required'],
    ['the questions cannot be read', { failQuestions: true }, 502],
    ['the rate limiter is down (fail closed)', { abuseLimiter: { async consume() { throw new Error('redis is gone'); } } }, 503],
  ];
  for (const [label, options, status, code] of cases) {
    await withWorld(options, async world => {
      const response = await world.post();
      assert.equal(response.status, status, label);
      if (code) assert.equal((await response.json()).code, code, label);
      assert.equal(world.calls.create, 0, `${label}: no spreadsheet created`);
    });
  }
});

test('a rate-limited request is answered with Retry-After and never reaches Google', async () => {
  const abuseLimiter = { async consume() { return { ok: false, reason: 'rate_limited', retryAfterSeconds: 60 }; } };
  await withWorld({ abuseLimiter }, async world => {
    const response = await world.post();
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '60');
    assert.equal(world.calls.create, 0);
  });
});

test('without the spreadsheet permission the status call still answers, saying authorization is awaited', async () => {
  await withWorld({ connection: connection({ scopes: ['openid', 'email', FORMS_SCOPE] }) }, async world => {
    const status = await world.get();
    assert.equal(status.status, 200);
    const body = await status.json();
    assert.equal(body.state, 'awaiting_authorization');
    assert.equal(body.canSync, false);
    assert.equal(body.sync, null);
  });
});

test('setting up syncing creates one spreadsheet with a header and reports a first sync', async () => {
  await withWorld({}, async world => {
    assert.equal((await world.get()).headers.get('cache-control'), 'no-store', 'the status call is never cached');
    const response = await world.post();
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(world.calls.create, 1);
    assert.equal(world.sheets.state.created[0].title, 'Customer feedback · Intake Responses');
    assert.equal(world.sheets.state.created[0].sheetTitle, 'Responses');
    assert.deepEqual(world.sheets.state.spreadsheets.get(body.sync.spreadsheetId).header, [
      'Response ID', 'Submitted at', 'Respondent email', 'What is your name?', 'Anything else?',
    ], 'one column per question, in form order, and none for a non-question');
    assert.equal(body.state, 'initial');
    assert.equal(body.canSync, true);
    assert.equal(body.sync.enabled, true);
    assert.equal(body.sync.syncedCount, 0);
    assert.equal(body.sync.lastSyncedAt, null);
    assert.match(body.sync.spreadsheetUrl, /^https:\/\/docs\.google\.com\/spreadsheets\/d\//);
  });
});

test('pressing it twice does not build a second spreadsheet', async () => {
  await withWorld({}, async world => {
    assert.equal((await world.post()).status, 201);
    const second = await world.post();
    assert.equal(second.status, 409);
    assert.equal((await second.json()).code, 'already_enabled');
    assert.equal(world.sheets.state.created.length, 1);
  });
});

test('a header that fails to write does not throw away the spreadsheet that was created', async () => {
  await withWorld({ failHeader: true }, async world => {
    const response = await world.post();
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.state, 'initial');
    assert.deepEqual(world.sheets.state.spreadsheets.get(body.sync.spreadsheetId).header, []);
    // The first scheduled run writes the header before any rows.
    const saved = await world.store.findByForm('user-a', FORM.id);
    assert.equal(saved.spreadsheetId, body.sync.spreadsheetId);
    assert.ok(saved.headerSignature.length > 2);
  });
});

test('a spreadsheet Google refuses to create is reported as a connection problem and not remembered', async () => {
  await withWorld({ failCreate: true }, async world => {
    const response = await world.post();
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'reauthorization_required');
    assert.equal(world.store.records.size, 0);
  });
});

test('the status call reports each sync state to the screen, uncached', async () => {
  const states = [
    [{ status: 'up_to_date', syncedCount: 12 }, 'up_to_date'],
    [{ status: 'pending', syncedCount: 0 }, 'initial'],
    [{ status: 'syncing', syncedCount: 3 }, 'syncing'],
    [{ status: 'delayed', lastErrorCode: 'rate_limited' }, 'delayed'],
    [{ status: 'failed', lastErrorCode: 'permission_revoked' }, 'permission_revoked'],
    [{ status: 'failed', lastErrorCode: 'destination_unavailable' }, 'destination_unavailable'],
    [{ status: 'failed', lastErrorCode: 'questions_changed' }, 'questions_changed'],
    [{ status: 'failed', lastErrorCode: 'internal_error' }, 'failed'],
    [{ status: 'disabled', enabled: false }, 'disabled'],
  ];
  for (const [overrides, expected] of states) {
    await withWorld({ store: storeWith(overrides) }, async world => {
      const response = await world.get();
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.state, expected, JSON.stringify(overrides));
      assert.equal(body.sync.lastSyncedAt, '2026-11-06T10:00:00.000Z');
      assert.equal(body.sync.syncedCount, overrides.syncedCount ?? 0);
    });
  }
});

test('a revoked grant is reported as such even when the last sync succeeded', async () => {
  await withWorld({ store: storeWith({ status: 'up_to_date', syncedCount: 4 }), connection: REVOKED }, async world => {
    const body = await (await world.get()).json();
    assert.equal(body.state, 'reconnect_required');
    assert.equal(body.canSync, false);
    assert.equal(body.sync.syncedCount, 4, 'what was already written is still reported');
  });
});

test('switching syncing off keeps the spreadsheet and stops the schedule', async () => {
  await withWorld({}, async world => {
    const created = await (await world.post()).json();
    const response = await world.del();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.state, 'disabled');
    assert.equal(body.sync.enabled, false);
    assert.ok(world.sheets.state.spreadsheets.get(created.sync.spreadsheetId), 'the file is still there');
    assert.equal((await (await world.get()).json()).state, 'disabled');
  });
});

test('syncing can be switched off even when Google access has lapsed', async () => {
  const store = storeWith({ status: 'failed', lastErrorCode: 'permission_revoked', attempt: 3 });
  await withWorld({ store, connection: REVOKED }, async world => {
    const response = await world.del();
    assert.equal(response.status, 200, 'a person can always stop it');
    assert.equal((await response.json()).state, 'disabled');
  });
});

test('switching a disabled sync back on resumes the same spreadsheet', async () => {
  await withWorld({}, async world => {
    const created = await (await world.post()).json();
    await world.del();
    const response = await world.post(`${SHEETS_PATH}/enable`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.state, 'initial');
    assert.equal(body.sync.spreadsheetId, created.sync.spreadsheetId, 'the same file, not a new one');
    assert.equal(world.calls.create, 1);
  });
});

test('starting over after switching off builds a new spreadsheet and leaves the old one alone', async () => {
  await withWorld({}, async world => {
    const first = await (await world.post()).json();
    await world.del();
    const second = await world.post();
    assert.equal(second.status, 201);
    const body = await second.json();
    assert.notEqual(body.sync.spreadsheetId, first.sync.spreadsheetId);
    assert.equal(body.sync.syncedCount, 0);
    assert.equal(world.sheets.state.created.length, 2);
    assert.ok(world.sheets.state.spreadsheets.get(first.sync.spreadsheetId), 'the old file is not deleted');
  });
});

test('asking for a sync now queues it; a switched-off sync cannot be nudged', async () => {
  await withWorld({}, async world => {
    await world.post();
    const response = await world.post(`${SHEETS_PATH}/sync`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.state, 'initial');
    assert.ok(body.sync.nextSyncAt, 'the worker is told it is due');
    assert.equal(world.calls.create, 1, 'and no second spreadsheet is created');

    await world.del();
    const disabled = await world.post(`${SHEETS_PATH}/sync`);
    assert.equal(disabled.status, 409);
    assert.equal((await disabled.json()).code, 'disabled');
  });
});

test('a form with no spreadsheet yet has nothing to resume, nudge or switch off', async () => {
  await withWorld({}, async world => {
    for (const path of [`${SHEETS_PATH}/enable`, `${SHEETS_PATH}/sync`]) {
      const response = await world.post(path);
      assert.equal(response.status, 404, path);
      assert.equal((await response.json()).code, 'not_enabled', path);
    }
    assert.equal((await world.del()).status, 404);
  });
});

test('no response ever carries a token', async () => {
  await withWorld({}, async world => {
    for (const body of [await (await world.post()).text(), await (await world.get()).text()]) {
      assert.ok(!body.includes('ACCESS_TOKEN'));
      assert.ok(!body.includes('accessToken'));
      assert.ok(!body.includes('refresh'));
    }
  });
});

/**
 * Who may see a form's response insights. This is the only place Intake reads respondent answers,
 * so the plan, form ownership and the optional responses permission are all checked.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createInsightsRouter } from '../src/modules/forms/insights/routes.ts';

const RESPONSES_SCOPE = 'https://www.googleapis.com/auth/forms.responses.readonly';
const FORMS_SCOPE = 'https://www.googleapis.com/auth/forms.body';

const FORM = { id: 'form-1', provider: 'google', providerFormId: 'google-form-1', title: 'Feedback', status: 'created' };
const WITH_RESPONSES = ['openid', 'email', FORMS_SCOPE, RESPONSES_SCOPE];

function connection(scopes = ['openid', 'email', FORMS_SCOPE]) {
  return {
    ok: true, provider: 'google', userId: 'user-a', externalAccountId: 'google-sub', externalAccountEmail: 'ada@gmail.com',
    scopes, accessToken: 'ACCESS_TOKEN', accessTokenExpiresAt: '2026-09-01T11:00:00.000Z',
  };
}

const answer = (id, minute, value) => ({
  responseId: id, createTime: `2026-09-01T10:0${minute}:00.000Z`, lastSubmittedTime: `2026-09-01T10:0${minute}:00.000Z`,
  respondentEmail: null, answers: { q1: [value] }, totalScore: null,
});

/** Request the insights with the given gate state; returns the response, its body and Google calls. */
async function request(options = {}) {
  const calls = { listResponses: 0 };
  const deps = {
    getSession: async () => (options.signedIn === false ? null : { id: 'user-a', email: 'a@intake.test', name: 'Ada' }),
    getForm: async (_userId, id) => (!options.foreignForm && id === FORM.id ? { ok: true, form: FORM } : { ok: false }),
    entitlement: async () => options.entitlement ?? { plan: 'pro', subscriptionStatus: 'active' },
    getConnection: async () => options.connection ?? connection(),
    googleClient: {
      async getForm() {
        return { items: [{ kind: 'question', questionId: 'q1', title: 'How was it?', questionType: 'RADIO', options: [{ value: 'Good' }, { value: 'Bad' }] }] };
      },
      async listResponses() {
        calls.listResponses += 1;
        return { responses: [answer('r1', 0, 'Good'), answer('r2', 1, 'Bad'), answer('r3', 2, 'Good')], nextPageToken: null };
      },
    },
  };
  const app = express();
  app.use('/api/forms', createInsightsRouter(deps));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/forms/${FORM.id}/insights`, { headers: { accept: 'application/json' } });
    return { status: response.status, body: await response.json(), calls };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('a person with the responses permission gets their summaries', async () => {
  const { status, body, calls } = await request({ connection: connection(WITH_RESPONSES) });
  assert.equal(status, 200);
  assert.equal(body.status, 'ready');
  assert.equal(body.insights.totalResponses, 3);
  assert.equal(body.insights.questions[0].title, 'How was it?');
  assert.equal(body.insights.questions[0].answered, 3);
  assert.equal(calls.listResponses, 1);
});

test('each missing piece of the gate gets its own code, and nothing is read from Google', async () => {
  // The workspace turns each code into its next step: allow the permission, upgrade, or reconnect.
  const cases = [
    ['no responses permission', {}, 403, 'responses_scope_required'],
    ['not on Pro', { entitlement: { plan: 'free', subscriptionStatus: 'none' } }, 403, 'pro_required'],
    ['no usable connection', { connection: { ok: false, provider: 'google', reason: 'not_connected' } }, 403, 'reauthorization_required'],
    // A foreign form is refused without a code that would explain itself.
    ['someone else’s form', { connection: connection(WITH_RESPONSES), foreignForm: true }, 404, undefined],
    ['signed out', { signedIn: false }, 401, 'skip'],
  ];
  for (const [label, options, expectedStatus, code] of cases) {
    const { status, body, calls } = await request(options);
    assert.equal(status, expectedStatus, label);
    if (code !== 'skip') assert.equal(body.code, code, label);
    assert.equal(calls.listResponses, 0, `${label}: nothing read`);
  }
});

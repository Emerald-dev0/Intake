import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfirmedResponse, parseDraftLoad, parseInterpretResponse, parsePublicDraft } from '../src/web/lib/drafts.ts';
import { parseFormSpecification } from '../src/modules/forms/validation.ts';

const spec = parseFormSpecification({ title: 'Intake registration', questions: [
  { id: 'name', title: 'Full name', type: 'short_text', required: true },
  { id: 'needs', title: 'Need help?', type: 'multiple_choice', required: true, options: ['Yes', 'No'] },
  { id: 'help', title: 'How?', type: 'long_text', visibility: { when: { question: 'needs', equals: 'Yes' } } },
] }).specification;
const row = (extra = {}) => ({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', provider: 'google', version: 1, status: 'ready', specification: spec,
  assumptions: [], warnings: [], result: null, createdAt: '2026-09-29T09:00:00.000Z', updatedAt: '2026-09-29T09:00:00.000Z', ...extra });
const clarify = reply => parseInterpretResponse(200, { status: 'needs_clarification', reply, question: 'Which options?' });

test('the browser accepts a readable server-owned draft in every reply shape', () => {
  const draft = parsePublicDraft(row());
  assert.equal(draft.specification.questions[2].visibility.when.question, 'needs');
  assert.equal(draft.specification.questions[2].required, false);
  assert.equal(parseDraftLoad(200, { draft: row() }).draft.version, 1);
  const longestValidEmailWarning = `"${'E'.repeat(500)}" was created as a short-answer question. The Google Forms API cannot turn on email validation, so Google will not check the format. Add it in Google Forms if you need it.`;
  assert.equal(parsePublicDraft(row({ warnings: [{ code: 'email_validation_unavailable', questionId: 'email', message: longestValidEmailWarning }] }))?.warnings[0].message, longestValidEmailWarning);
  for (const [status, body, reply] of [
    [201, { status: 'ready', draft: row(), reply: '  Built it as a seven-question form.  ' }, '  Built it as a seven-question form.  '],
    [200, { status: 'needs_clarification', question: 'Which options?', reply: 'One detail first.' }, 'One detail first.'],
    [200, { status: 'unsupported', explanation: 'File uploads are not supported.', reply: 'Not that one.' }, 'Not that one.'],
  ]) {
    const parsed = parseInterpretResponse(status, body);
    assert.equal(parsed.status, body.status, body.status);
    assert.equal(parsed.reply, reply, `${body.status} keeps the chat sentence`);
  }
  for (const bad of [undefined, '   ', 'x'.repeat(401), 7]) {
    const parsed = clarify(bad);
    assert.equal(parsed.status, 'needs_clarification');
    assert.equal(parsed.reply, undefined, `reply ${String(bad).slice(0, 20)} is dropped`);
  }
});

test('unreadable specifications, unknown owners/ids and malformed union replies fail closed', () => {
  for (const broken of [
    row({ id: 'javascript:alert(1)' }), row({ provider: 'microsoft' }), row({ version: 0 }), row({ status: 'pending' }),
    row({ specification: { title: 'No questions', questions: [] } }),
    row({ specification: { ...spec, questions: [{ ...spec.questions[0], type: 'file' }] } }),
    row({ specification: { ...spec, questions: [{ ...spec.questions[0], title: '<script>', options: ['oops'] }] } }),
    row({ assumptions: Array(7).fill('x') }), row({ status: 'created', result: null }), row({ status: 'creating', result: { ok: true } }),
    row({ status: 'ready', result: { ok: false, failure: { code: 'provider_error', error: 'Unknown', outcome: 'unknown', requestId: 'req_unknown' } } }),
    row({ status: 'blocked', result: { ok: false, failure: { code: 'provider_not_connected', error: 'Not connected', outcome: 'not_created', requestId: 'req_none' } } }),
  ]) assert.equal(parsePublicDraft(broken), null, JSON.stringify(broken));
  for (const body of [{ status: 'ready', draft: row({ specification: null }) }, { status: 'ready', draft: null }, { status: 'needs_clarification' }, 'not JSON']) {
    assert.equal(parseInterpretResponse(200, body).status, 'error', JSON.stringify(body));
  }
});

test('creation responses render only verified Google links and never assume success for unreadable bodies', () => {
  const form = { id: 'f', provider: 'google', providerFormId: '1FAfakeForm0001abcdefghijklmnop', title: 'Live form', published: true, createdAt: null,
    responderUrl: 'javascript:alert(1)', editUrl: 'https://evil.example/forms/d/a/edit' };
  const parsed = parseConfirmedResponse(201, { requestId: 'req_1', form, warnings: [], draft: row({ status: 'created', result: { ok: true, requestId: 'req_1', form, warnings: [] } }) });
  assert.equal(parsed.result.ok, true);
  assert.deepEqual([parsed.result.form.responderUrl, parsed.result.form.editUrl, parsed.draft.result.form.responderUrl], [null, null, null]);
  const unreadable = parseConfirmedResponse(201, { form: { title: 'only title' } });
  assert.equal(unreadable.result.ok, false);
  assert.equal(unreadable.draft, null);
  assert.equal(unreadable.result.failure.outcome, undefined, 'the page must treat an unreadable success as uncertain');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleFormsClient, GoogleFormsApiError, MAX_RESPONSE_PAGE_SIZE } from '../src/modules/forms/providers/google/client.ts';
import { isRetryable, retryDelayMs, withRetry } from '../src/modules/forms/providers/google/retry.ts';

const FORM_ID = '1FAIpQLSfakeFormId123';
const EMPTY = [{ body: { responses: [] } }];

/** A client whose answers are scripted, plus the requests it would have sent. */
function harness(responses = EMPTY) {
  const sent = [];
  const queue = [...responses];
  const client = createGoogleFormsClient({
    fetchImpl: async (url, init) => {
      sent.push({ url: String(url), init });
      const { status = 200, body = {} } = queue.length > 1 ? queue.shift() : queue[0];
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    },
  });
  return { client, sent, query: index => new URL(sent[index].url).searchParams };
}

const text = (...values) => ({ textAnswers: { answers: values.map(value => ({ value })) } });
const responseBody = (responseId, answers, extra = {}) => ({ responseId, createTime: '2026-11-06T09:00:00.000Z', lastSubmittedTime: '2026-11-06T09:02:00.000Z', answers, ...extra });
const onlyResponse = async responses => (await harness([{ body: { responses } }]).client.listResponses('token', FORM_ID)).responses;
const httpError = (httpStatus, extra = {}) => new GoogleFormsApiError({ operation: 'forms.listResponses', kind: 'http', httpStatus, ...extra });

test('page size: sent as asked, clamped to the maximum, omitted by default', async () => {
  const asked = harness([{ body: { responses: [responseBody('r1', { q1: text('Yes') })] } }]);
  const page = await asked.client.listResponses('token', FORM_ID, { pageSize: 250 });
  assert.equal(asked.query(0).get('pageSize'), '250');
  assert.equal(asked.query(0).get('pageToken'), null);
  assert.equal(asked.query(0).get('filter'), null, 'no filter means the request looks exactly as it always did');
  assert.equal(page.responses.length, 1);
  assert.equal(page.nextPageToken, null);

  const huge = harness();
  await huge.client.listResponses('token', FORM_ID, { pageSize: 99_999 });
  assert.equal(huge.query(0).get('pageSize'), String(MAX_RESPONSE_PAGE_SIZE));
  assert.equal(MAX_RESPONSE_PAGE_SIZE, 5000, 'the documented maximum');

  const none = harness();
  await none.client.listResponses('token', FORM_ID);
  assert.equal(none.query(0).get('pageSize'), null, 'Google decides the page size when none is given');
});

test('the page token is carried forward, so a second page is the next page and not the first', async () => {
  const { client, query } = harness([
    { body: { responses: [responseBody('r1', {})], nextPageToken: 'TOKEN_2' } },
    { body: { responses: [responseBody('r2', {})] } },
  ]);
  const first = await client.listResponses('token', FORM_ID, { pageSize: 2 });
  assert.equal(first.nextPageToken, 'TOKEN_2');
  const second = await client.listResponses('token', FORM_ID, { pageSize: 2, pageToken: first.nextPageToken });
  assert.equal(query(1).get('pageToken'), 'TOKEN_2');
  assert.equal(query(1).get('pageSize'), '2', 'the same page size, so the pages stay comparable');
  assert.equal(second.nextPageToken, null, 'the last page says so instead of leaving it to be guessed');
});

test('a start time becomes the documented UTC filter, strict when exclusive', async () => {
  for (const [options, filter] of [
    [{ since: '2026-10-01T00:00:00.000Z' }, 'timestamp >= 2026-10-01T00:00:00.000Z'],
    [{ since: '2026-10-01T00:00:00Z', sinceExclusive: true }, 'timestamp > 2026-10-01T00:00:00Z'],
  ]) {
    const { client, query } = harness();
    await client.listResponses('token', FORM_ID, options);
    assert.equal(query(0).get('filter'), filter, JSON.stringify(options));
  }
});

test('bad page sizes, page tokens and start times are refused before any request; a raw query cannot be smuggled in', async () => {
  const { client, sent } = harness();
  const malformed = error => error instanceof GoogleFormsApiError && error.info.kind === 'malformed_response';
  const cases = [
    ...[0, -1, 1.5, '100', Number.NaN].map(pageSize => [{ pageSize }, malformed]),
    ...['', 'x'.repeat(5000), 42, {}].map(pageToken => [{ pageToken }, GoogleFormsApiError]),
    ...['timestamp > 2026-01-01T00:00:00Z', '2026-01-01', '2026-01-01T00:00:00+01:00', 'yesterday', "2026-01-01T00:00:00Z' OR 'x", ''].map(since => [{ since }, malformed]),
  ];
  for (const [options, expected] of cases) await assert.rejects(client.listResponses('token', FORM_ID, options), expected, JSON.stringify(options));
  assert.equal(sent.length, 0, 'a rejected option never becomes a request');
});

test('options nobody documented are ignored rather than forwarded', async () => {
  const { client, query } = harness();
  await client.listResponses('token', FORM_ID, { pageSize: 10, filter: 'timestamp > 2020-01-01T00:00:00Z', orderBy: 'x', fields: '*' });
  assert.deepEqual([...query(0).keys()].sort(), ['pageSize']);
});

test('one response carries its id, times, email, score and every answer value in order', async () => {
  const [response] = await onlyResponse([responseBody('r1', { q1: text('Ada'), q2: text('One', 'Two') }, { respondentEmail: 'ada@example.com', totalScore: 7 })]);
  assert.deepEqual(response, {
    ...response,
    responseId: 'r1', createTime: '2026-11-06T09:00:00.000Z', lastSubmittedTime: '2026-11-06T09:02:00.000Z',
    respondentEmail: 'ada@example.com', totalScore: 7, answers: { q1: ['Ada'], q2: ['One', 'Two'] },
  });
});

test('missing email, times and score are null, never invented; non-UTC times are normalized', async () => {
  const [noEmail] = await onlyResponse([responseBody('r1', {}, { respondentEmail: undefined })]);
  assert.equal(noEmail.respondentEmail, null);
  const [bare] = await onlyResponse([{ responseId: 'r1', answers: {} }]);
  assert.deepEqual([bare.createTime, bare.lastSubmittedTime, bare.totalScore], [null, null, null]);
  const [offset] = await onlyResponse([{ responseId: 'r1', lastSubmittedTime: '2026-11-06T10:02:00+01:00', answers: {} }]);
  assert.equal(offset.lastSubmittedTime, '2026-11-06T09:02:00.000Z');
});

test('a response without an id is dropped, and empty or non-string answers are left out', async () => {
  const responses = await onlyResponse([
    { answers: { q1: text('x') } },
    responseBody('r2', { q1: text('   ', 42, 'kept'), q2: text(), 'bad id with spaces': text('ignored'), deletedQuestion: text('still here') }),
  ]);
  assert.deepEqual(responses.map(response => response.responseId), ['r2']);
  assert.deepEqual(responses[0].answers, { q1: ['kept'], deletedQuestion: ['still here'] }, 'an answer to a removed question is still the respondent\'s answer');
});

test('one response is read on its own with the user\'s token; a bad id is refused without a request', async () => {
  const { client, sent } = harness([{ body: responseBody('r1', { q1: text('Yes') }) }]);
  assert.equal((await client.getResponse('token', FORM_ID, 'r1')).responseId, 'r1');
  const url = new URL(sent[0].url);
  assert.equal(url.pathname, `/v1/forms/${FORM_ID}/responses/r1`);
  assert.equal(url.search, '');
  assert.equal(sent[0].init.method, 'GET');
  assert.equal(sent[0].init.headers.authorization, 'Bearer token');
  for (const responseId of ['', '../x', 'a/b', 'has space', 'x'.repeat(300), null, 42]) {
    await assert.rejects(client.getResponse('token', FORM_ID, responseId), GoogleFormsApiError, String(responseId));
  }
  assert.equal(sent.length, 1);
});

test('a response Google does not have surfaces as a plain 404 error, not an empty response', async () => {
  const { client } = harness([{ status: 404, body: { error: { code: 404, status: 'NOT_FOUND', message: 'Requested entity was not found.' } } }]);
  await assert.rejects(client.getResponse('token', FORM_ID, 'gone'), error => error instanceof GoogleFormsApiError && error.info.kind === 'http' && error.info.httpStatus === 404);
});

test('only the failures that can improve are retried', () => {
  const cases = [
    [httpError(429), true], [httpError(500), true], [httpError(503), true],
    [new GoogleFormsApiError({ operation: 'forms.listResponses', kind: 'network' }), true],
    [new GoogleFormsApiError({ operation: 'forms.listResponses', kind: 'timeout' }), true],
    [httpError(400), false], [httpError(401), false], [httpError(403), false], [httpError(404), false],
    [new Error('something else'), false],
  ];
  for (const [error, expected] of cases) assert.equal(isRetryable(error), expected, `${error.info?.kind ?? 'plain'} ${error.info?.httpStatus ?? ''}`);
});

test('a retry waits longer each time, within a bound, and honours what Google asked for', () => {
  const options = { baseDelayMs: 400, maxDelayMs: 4000, random: () => 0 };
  for (const [attempt, retryAfter, expected, why] of [[1, undefined, 400], [2, undefined, 800], [3, undefined, 1600], [20, undefined, 4000, 'never unbounded'], [1, 2, 2000, 'Retry-After wins'], [1, 600, 4000, 'but is itself capped']]) {
    assert.equal(retryDelayMs(attempt, retryAfter, options), expected, why ?? `attempt ${attempt}`);
  }
  assert.ok(retryDelayMs(1, undefined, { ...options, random: () => 0.999 }) > 400, 'jitter, so a crowd does not return at once');
});

test('withRetry retries transient failures, never permanent ones, and stops at the attempt limit', async () => {
  let attempts = 0;
  const waits = [];
  const result = await withRetry(async () => {
    attempts += 1;
    if (attempts < 3) throw httpError(429, { retryAfterSeconds: 1 });
    return 'page';
  }, { sleep: async ms => { waits.push(ms); }, random: () => 0 });
  assert.deepEqual([result, attempts, waits], ['page', 3, [1000, 1000]], 'each retry waits as long as Google asked');

  attempts = 0;
  await assert.rejects(withRetry(async () => { attempts += 1; throw httpError(403); }, { sleep: async () => {} }), GoogleFormsApiError);
  assert.equal(attempts, 1, 'a permanent failure is not retried');

  attempts = 0;
  await assert.rejects(withRetry(async () => { attempts += 1; throw httpError(503); }, { attempts: 3, sleep: async () => {}, random: () => 0 }), error => error.info.httpStatus === 503);
  assert.equal(attempts, 3);
});

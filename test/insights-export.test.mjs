/**
 * The response export: the CSV file (a fixed column per question, answers that survive commas and
 * line breaks, cells a spreadsheet cannot be tricked into running) and the gate in front of it (no
 * looser than the summary's, and a failure halfway through says so inside the file).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { buildResponsesCsv, csvCell, csvFilename, csvPreamble, csvResponseLine } from '../src/modules/forms/insights/export.ts';
import { createInsightsRouter } from '../src/modules/forms/insights/routes.ts';
import { GoogleFormsApiError } from '../src/modules/forms/providers/google/client.ts';

const RESPONSES_SCOPE = 'https://www.googleapis.com/auth/forms.responses.readonly';
const FORMS_SCOPE = 'https://www.googleapis.com/auth/forms.body';
const EXPORTED_AT = new Date('2026-11-06T12:34:56.000Z');

const FORM = {
  id: 'form-1', provider: 'google', providerFormId: '1FAIpQLSfakeFormId123', title: 'Customer feedback',
  status: 'created', failureStage: null, editUrl: null, responderUrl: null,
  createdAt: '2026-09-01T10:00:00.000Z', description: null, source: 'created',
  lastSyncedAt: null, archivedAt: null, updatedAt: '2026-09-01T10:00:00.000Z',
};

const QUESTIONS = [
  { id: 'q1', title: 'What is your name?' },
  { id: 'q2', title: 'How did you hear about us?' },
  { id: 'q3', title: 'Anything else?' },
];

/** A response as the client normalizes it: answers map question id to the values given. */
function response(responseId, answers, extra = {}) {
  return {
    responseId, createTime: '2026-11-06T09:00:00.000Z', lastSubmittedTime: '2026-11-06T09:02:00.000Z',
    respondentEmail: null, answers, totalScore: null, ...extra,
  };
}

/**
 * A small RFC 4180 reader, so a test can say "this cell is exactly that" instead of matching text.
 * It only understands what the builder writes: quoted fields, doubled quotes, CRLF records.
 */
function parseCsv(csv) {
  const records = [];
  let record = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (quoted) {
      if (char === '"' && csv[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') { record.push(cell); cell = ''; }
    else if (char === '\r' && csv[index + 1] === '\n') {
      record.push(cell); records.push(record); record = []; cell = ''; index += 1;
    } else if (char === '\n') { record.push(cell); records.push(record); record = []; cell = ''; }
    else cell += char;
  }
  if (cell || record.length) { record.push(cell); records.push(record); }
  return records;
}

/** Comments are the `#` lines; everything else is the table. A response id never starts with `#`. */
const isComment = record => record[0].startsWith('#');

/** The table: header first, then one record per response. */
const table = csv => parseCsv(csv).filter(record => !isComment(record));
const dataRows = csv => table(csv).slice(1);
const comments = csv => parseCsv(csv).filter(isComment).map(record => record[0]);
const build = (responses = [], questions = QUESTIONS, formTitle = 'F') => buildResponsesCsv({ formTitle, questions, responses, exportedAt: EXPORTED_AT, siteUrl: 'intake.calder.click' });

test('the file names itself by the day it was made', () => {
  assert.equal(csvFilename(EXPORTED_AT), 'intake-form-responses-2026-11-06.csv');
  assert.equal(csvFilename(new Date('2026-01-01T23:59:59.000Z')), 'intake-form-responses-2026-01-01.csv');
});

test('the credit block says where the file came from, nothing about respondents, and survives a newline in the title', () => {
  const lines = comments(build([], QUESTIONS, 'Customer feedback'));
  assert.equal(lines[0], '# Exported from Intake - intake.calder.click');
  assert.ok(lines.includes('# Form: Customer feedback'));
  assert.ok(lines.includes('# Exported: 2026-11-06T12:34:56.000Z'));
  assert.equal(lines.some(line => line.includes('ada@')), false);
  assert.ok(comments(build([], [], 'Line one\nLine two')).includes('# Form: Line one Line two'));
});

test('the columns are the questions in form order, quoted when they need it', () => {
  assert.deepEqual(table(build())[0], ['Response ID', 'Submitted at', 'Respondent email', 'What is your name?', 'How did you hear about us?', 'Anything else?']);
  const comma = build([response('r1', { q1: ['Abuja'] })], [{ id: 'q1', title: 'Which city, exactly?' }]);
  assert.deepEqual(table(comma)[0], ['Response ID', 'Submitted at', 'Respondent email', 'Which city, exactly?']);
  assert.deepEqual(dataRows(comma)[0], ['r1', '2026-11-06T09:02:00.000Z', '', 'Abuja']);
});

test('each response is one row as wide as the header, with every answer in its own column', () => {
  const cases = [
    ['id, time and sender', response('r1', { q1: ['Ada'] }, { respondentEmail: 'ada@example.com' }), ['r1', '2026-11-06T09:02:00.000Z', 'ada@example.com', 'Ada', '', '']],
    ['a skipped question leaves an empty cell', response('r1', { q1: ['Ada'], q3: ['Nothing to add'] }), ['r1', '2026-11-06T09:02:00.000Z', '', 'Ada', '', 'Nothing to add']],
    ['no answers is still a row', response('r1', {}), ['r1', '2026-11-06T09:02:00.000Z', '', '', '', '']],
    ['several answers stay in one cell', response('r1', { q2: ['A friend', 'A podcast'] }), ['r1', '2026-11-06T09:02:00.000Z', '', '', 'A friend, A podcast', '']],
    ['commas, quotes and line breaks survive', response('r1', { q3: ['Hello, "world"\nthen a new line'] }), ['r1', '2026-11-06T09:02:00.000Z', '', '', '', 'Hello, "world"\nthen a new line']],
  ];
  for (const [label, item, expected] of cases) {
    const rows = dataRows(build([item]));
    assert.equal(rows.length, 1, label);
    assert.deepEqual(rows[0], expected, label);
  }
});

test('an answer in another script arrives as typed, as characters not escapes', () => {
  const csv = build([response('r1', { q1: ['アダ', 'Ada 🎉', 'أدا'] })], [{ id: 'q1', title: 'Name in your own language' }]);
  assert.equal(dataRows(csv)[0][3], 'アダ, Ada 🎉, أدا');
  assert.equal(Buffer.from(csv, 'utf8').toString('utf8'), csv);
  assert.equal(csv.includes('\\u30a2'), false);
});

test('a value that a spreadsheet would run is neutralized where it stands, in answers and titles', () => {
  for (const dangerous of ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '=HYPERLINK("http://x","click")']) {
    const cell = dataRows(build([response('r1', { q1: [dangerous] })], [{ id: 'q1', title: 'Answer' }]))[0][3];
    assert.equal(cell.startsWith("'"), true, `the cell is neutralized: ${cell}`);
    assert.equal(cell.slice(1), dangerous, 'and still says what the respondent wrote');
  }
  assert.deepEqual(table(build([], [{ id: 'q1', title: '=cmd|calc' }]))[0].slice(3), ["'=cmd|calc"]);
});

test('a cell is quoted only when needed, and null bytes are dropped', () => {
  for (const [input, expected] of [['plain', 'plain'], ['a,b', '"a,b"'], ['say "hi"', '"say ""hi"""'], ['line\nbreak', '"line\nbreak"'], ['', ''], ['a\u0000b', 'ab']]) {
    assert.equal(csvCell(input), expected, JSON.stringify(input));
  }
});

test('the built file ends with a newline, and streaming it gives the same document', () => {
  const responses = [response('r1', { q1: ['Ada'] }), response('r2', { q2: ['A friend'] })];
  const whole = build(responses);
  assert.ok(whole.endsWith('\r\n'));
  assert.equal(dataRows(whole).length, 2);
  const streamed = [
    csvPreamble({ formTitle: 'F', questions: QUESTIONS, responses: [], exportedAt: EXPORTED_AT, siteUrl: 'intake.calder.click' }),
    ...responses.map(item => csvResponseLine(QUESTIONS, item)),
  ].join('');
  assert.equal(streamed, whole);
});

// ---------------------------------------------------------------------- the gate

function connection(overrides = {}) {
  return {
    ok: true, provider: 'google', userId: 'user-a', externalAccountId: 'google-sub', externalAccountEmail: 'ada@gmail.com',
    scopes: ['openid', 'email', FORMS_SCOPE, RESPONSES_SCOPE], accessToken: 'ACCESS_TOKEN', accessTokenExpiresAt: '2026-09-01T11:00:00.000Z',
    ...overrides,
  };
}

/**
 * A router with a scripted Google behind it. `pages` is one entry per listResponses call: a body of
 * responses, or a function that throws to simulate Google failing at that point.
 */
async function withWorld(options, fn) {
  const calls = { listResponses: [], getForm: 0 };
  const pages = [...(options.pages ?? [{ responses: [response('r1', {})], nextPageToken: null }])];
  const deps = {
    getSession: async () => (options.signedIn === false ? null : { id: 'user-a', email: 'a@intake.test', name: 'Ada' }),
    getForm: async (userId, id) => (id === FORM.id ? { ok: true, form: FORM } : { ok: false }),
    entitlement: async () => options.entitlement ?? { plan: 'pro', subscriptionStatus: 'active' },
    getConnection: async () => options.connection ?? connection(),
    googleClient: {
      async getForm() {
        calls.getForm += 1;
        return {
          items: [
            { kind: 'question', questionId: 'q1', title: 'What is your name?', questionType: 'short_text' },
            { kind: 'section', title: 'About you' },
            { kind: 'question', questionId: 'q2', title: 'How did you hear about us?', questionType: 'checkboxes' },
          ],
        };
      },
      async listResponses(_token, _formId, query) {
        calls.listResponses.push(query);
        const next = pages.length > 1 ? pages.shift() : pages[0];
        if (typeof next === 'function') return next();
        return next;
      },
    },
    sleep: async () => {},
    now: () => EXPORTED_AT,
  };
  const app = express();
  app.use('/api/forms', createInsightsRouter(deps));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ calls, get: (path = EXPORT) => fetch(`${base}${path}`) });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const EXPORT = `/api/forms/${FORM.id}/insights/export.csv`;
const googleError = (httpStatus, extra = {}) => () => { throw new GoogleFormsApiError({ operation: 'forms.listResponses', kind: 'http', httpStatus, ...extra }); };

test('the export hands over a named CSV file rather than something a browser might render', async () => {
  await withWorld({}, async world => {
    const response = await world.get();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="intake-form-responses-2026-11-06.csv"');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const body = await response.text();
    assert.ok(body.includes('# Exported from Intake'));
    assert.ok(body.includes('What is your name?'));
  });
});

test('the gate is the summary’s: no file, no read from Google, when any check fails', async () => {
  const cases = [
    ['signed out', { signedIn: false }, EXPORT, 401],
    ['someone else’s form reads as missing', {}, '/api/forms/someone-elses-form/insights/export.csv', 404],
    ['not on Pro', { entitlement: { plan: 'free', subscriptionStatus: 'none' } }, EXPORT, 403, 'pro_required'],
    ['no responses permission', { connection: connection({ scopes: ['openid', 'email', FORMS_SCOPE] }) }, EXPORT, 403, 'responses_scope_required'],
    ['connection needs reconnecting', { connection: { ok: false, provider: 'google', reason: 'expired' } }, EXPORT, 403, 'reauthorization_required'],
    ['no responses at all', { pages: [{ responses: [], nextPageToken: null }] }, EXPORT, 404, 'no_responses'],
  ];
  for (const [label, options, path, status, code] of cases) {
    await withWorld(options, async world => {
      const response = await world.get(path);
      assert.equal(response.status, status, label);
      assert.equal(response.headers.get('content-disposition'), null, `${label}: not even an empty file`);
      if (code) assert.equal((await response.json()).code, code, label);
      if (code === 'no_responses') return;
      assert.equal(world.calls.listResponses.length, 0, `${label}: nothing read`);
      assert.equal(world.calls.getForm, 0, `${label}: no questions read`);
    });
  }
});

test('every page is read with a bounded size, and every response appears exactly once', async () => {
  const pages = [
    { responses: [response('r1', { q1: ['Ada'] }), response('r2', { q1: ['Bola'] })], nextPageToken: 'PAGE_2' },
    { responses: [response('r3', { q1: ['Chidi'] })], nextPageToken: 'PAGE_3' },
    // A page token that hands back a row already written must not duplicate it.
    { responses: [response('r2', { q1: ['Bola'] }), response('r4', { q1: ['Dayo'] })], nextPageToken: null },
  ];
  await withWorld({ pages }, async world => {
    const response = await world.get();
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.deepEqual(world.calls.listResponses.map(call => call.pageToken), [undefined, 'PAGE_2', 'PAGE_3']);
    for (const call of world.calls.listResponses) assert.equal(call.pageSize, 1000);
    assert.deepEqual(dataRows(body).map(row => row[0]), ['r1', 'r2', 'r3', 'r4']);
    assert.ok(body.includes('# End of export. 4 responses written.'));
  });
});

test('an export that stops early, or hits the page cap, says so inside the file', async () => {
  await withWorld({ pages: [{ responses: [response('r1', {})], nextPageToken: 'PAGE_2' }, googleError(403)] }, async world => {
    const response = await world.get();
    const body = await response.text();
    assert.equal(response.status, 200, 'the download already started, so the status cannot change');
    assert.ok(body.includes('r1,'), 'what was read is kept');
    assert.ok(body.includes('# INCOMPLETE: 1 responses were written before this happened.'));
    assert.ok(body.includes('Reconnect Google Forms'), 'the file names the fix');
    assert.equal(body.includes('# End of export'), false, 'an incomplete file must not claim to be complete');
  });
  // A token that never ends would page forever; the cap bounds Google calls too.
  await withWorld({ pages: [{ responses: [response('r1', {})], nextPageToken: 'NEVER_ENDS' }] }, async world => {
    const body = await (await world.get()).text();
    assert.ok(body.includes('# STOPPED'));
    assert.equal(body.includes('# End of export'), false);
    assert.ok(world.calls.listResponses.length <= 400);
    assert.deepEqual(dataRows(body).map(row => row[0]), ['r1'], 'a repeated row is not written twice');
  });
});

test('a rate limit is waited out and the export continues', async () => {
  let attempt = 0;
  const pages = [
    { responses: [response('r1', {})], nextPageToken: 'PAGE_2' },
    () => {
      attempt += 1;
      if (attempt === 1) googleError(429, { retryAfterSeconds: 1 })();
      return { responses: [response('r2', {})], nextPageToken: null };
    },
  ];
  await withWorld({ pages }, async world => {
    assert.deepEqual(dataRows(await (await world.get()).text()).map(row => row[0]), ['r1', 'r2']);
    assert.equal(attempt, 2);
  });
});

test('a first page that fails is an error before any file starts; a refusal is not retried', async () => {
  await withWorld({ pages: [googleError(500)] }, async world => {
    const response = await world.get();
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('content-disposition'), null);
  });
  await withWorld({ pages: [googleError(403)] }, async world => {
    const response = await world.get();
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'reauthorization_required');
    assert.equal(world.calls.listResponses.length, 1);
  });
});

test('a start date is normalised to UTC, and unknown parameters are never forwarded', async () => {
  const cases = [
    ['?since=2026-10-01', { since: '2026-10-01T00:00:00.000Z', sinceExclusive: false, pageSize: 1000 }],
    ['?since=2026-10-01T09:00:00Z&since_exclusive=true', { since: '2026-10-01T09:00:00.000Z', sinceExclusive: true, pageSize: 1000 }],
    ['?filter=timestamp%20%3E%202020-01-01T00%3A00%3A00Z&pageSize=50000&fields=*', { since: undefined, pageSize: 1000 }],
  ];
  for (const [query, expected] of cases) {
    await withWorld({}, async world => {
      await (await world.get(`${EXPORT}${query}`)).text();
      const [call] = world.calls.listResponses;
      for (const [key, value] of Object.entries(expected)) assert.equal(call[key], value, `${query}: ${key}`);
    });
  }
});

test('a date that is not a date is refused instead of being passed on to Google', async () => {
  await withWorld({}, async world => {
    for (const since of ['yesterday', '2026-13-45', "2026-01-01' OR 1=1", '']) {
      const response = await world.get(`${EXPORT}?since=${encodeURIComponent(since)}`);
      assert.equal(response.status, 400, since);
      assert.equal((await response.json()).code, 'invalid_since');
    }
    assert.equal(world.calls.listResponses.length, 0);
  });
});

test('a filtered export with nothing in range points at an earlier date', async () => {
  await withWorld({ pages: [{ responses: [], nextPageToken: null }] }, async world => {
    const response = await world.get(`${EXPORT}?since=2030-01-01`);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /earlier date/i);
  });
});

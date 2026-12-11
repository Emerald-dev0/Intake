/**
 * Whether a worksheet somebody picked can receive rows. Every failure here is somebody else's data:
 * an empty worksheet is initialised, this form's own table is reused, anything else is refused.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessWorksheet, headerMatches, SAMPLE_ROWS } from '../src/modules/forms/sheets/destination.ts';
import { headerFor } from '../src/modules/forms/sheets/sync.ts';

const HEADER = headerFor([{ id: 'q1', title: 'What is your name?' }, { id: 'q2', title: 'Anything else?' }]);
const assess = sample => assessWorksheet({ sample, expectedHeader: HEADER });

test('an empty worksheet is empty, with no reason to fix anything', () => {
  for (const sample of [[], [[]], [[], [], []], [['', '', '']]]) {
    const result = assess(sample);
    assert.equal(result.verdict, 'empty', JSON.stringify(sample));
    assert.equal(result.reason, null);
    assert.equal(result.existingRows, 0);
  }
});

test('a worksheet that already holds this form’s table is compatible, and counts what is in it', () => {
  const result = assess([HEADER, ['r1', '2026-11-06T10:00:00.000Z', '', 'Ada', ''], ['r2', '2026-11-06T10:01:00.000Z', '', 'Bola', 'Yes']]);
  assert.equal(result.verdict, 'compatible');
  assert.equal(result.reason, null);
  assert.equal(result.existingRows, 2, 'these are the rows a sync will skip rather than repeat');
  assert.equal(result.existingIds, 2);
  // Google trims trailing empty cells on read, but a sheet may hold them.
  assert.equal(assess([[...HEADER, '', ''], ['r1', 'x', '', 'Ada', '', '', '']]).verdict, 'compatible');
});

test('anything that is not this form’s table is refused with a reason', () => {
  const cases = [
    ['a header of its own', [['Name', 'Email'], ['Ada', 'ada@example.com']], /content of its own/],
    ['a header with no data', [['Name', 'Email']], /content of its own/],
    ['rows with no header', [['Ada', 'ada@example.com', '2026-11-06']], /content of its own/],
    ['a number in a cell', [['Name', 42]], /content of its own/],
    // Intake reads from row 1, so a table that starts lower is not guessed at.
    ['a table deeper in the sheet', [['', ''], ['Name', 'Email'], ['Ada', 'ada@example.com']], /content of its own/],
    ['another form’s Intake table', [['Response ID', 'Submitted at', 'Respondent email', 'How was it?'], ['r1', 'x', '', 'Good']], /different set of questions/],
    // INSERT_ROWS would shift notes beside the table even though the header matches.
    ['content beside the table', [HEADER, ['r1', 'x', '', 'Ada', '', '', 'a note somebody typed']], /other data in the columns beside it/],
  ];
  for (const [label, sample, reason] of cases) {
    const result = assess(sample);
    assert.equal(result.verdict, 'unsuitable', label);
    assert.match(result.reason, reason, label);
  }
  assert.equal(SAMPLE_ROWS, 25);
});

test('header comparison trims and ignores what Google omits', () => {
  for (const [found, expected, matches] of [
    [[' Response ID ', 'Submitted at'], ['Response ID', 'Submitted at'], true],
    [['Response ID'], ['Response ID', 'Submitted at'], false],
    [['Response ID', 'Submitted at', '', ''], ['Response ID', 'Submitted at'], true],
    [[], ['Response ID'], false],
  ]) {
    assert.equal(headerMatches(found, expected), matches, JSON.stringify(found));
  }
});

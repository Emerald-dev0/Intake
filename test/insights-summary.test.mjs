import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeResponses, topPhrases } from '../src/modules/forms/insights/summary.ts';

const QUESTIONS = [
  { id: 'q1', title: 'How satisfied?', kind: 'scale' },
  { id: 'q2', title: 'Choose color', kind: 'choice', options: ['Red', 'Blue', 'Green'] },
  { id: 'q3', title: 'Any comments?', kind: 'text' },
];

const ANSWERS = [
  { q1: ['5'], q2: ['Red'], q3: ['Great product'] },
  { q1: ['4'], q2: ['Blue'], q3: ['Could be better'] },
  { q1: ['5'], q2: ['Red'], q3: ['Love it'] },
  { q1: ['3'], q2: ['Green'], q3: ['Okay'] },
  { q1: ['4'], q2: ['Blue'], q3: ['Good'] },
];

test('summarizeResponses totals responses and summarises each kind of question', () => {
  const summary = summarizeResponses(QUESTIONS, ANSWERS);
  assert.equal(summary.totalResponses, 5);
  assert.equal(summary.truncated, false);
  const [scale, choice, text] = ['q1', 'q2', 'q3'].map(id => summary.questions.find(q => q.id === id));
  assert.deepEqual([scale.kind, scale.answered, scale.average], ['scale', 5, 4.2]);
  assert.deepEqual([choice.kind, choice.answered], ['choice', 5]);
  assert.deepEqual(Object.fromEntries(choice.choices.map(c => [c.label, c.count])), { Red: 2, Blue: 2, Green: 1 });
  assert.deepEqual([text.kind, text.answered], ['text', 5]);
  assert.ok(text.topPhrases !== undefined);
});

test('answered counts skip blanks and unknown ids, and are per question rather than per response', () => {
  const summary = summarizeResponses(QUESTIONS, [...ANSWERS, { q99: ['ignored'] }, { q1: [''] }, { q1: ['   '] }]);
  assert.equal(summary.totalResponses, 8);
  assert.equal(summary.questions.find(q => q.id === 'q1').answered, 5);

  const sparse = summarizeResponses(QUESTIONS, [{ q1: ['5'], q2: ['Red'] }, { q1: ['4'] }, { q2: ['Blue'] }]);
  assert.equal(sparse.totalResponses, 3);
  assert.deepEqual(sparse.questions.slice(0, 2).map(q => q.answered), [2, 2]);

  const empty = summarizeResponses(QUESTIONS, []);
  assert.equal(empty.totalResponses, 0);
  assert.ok(empty.questions.every(q => q.answered === 0));
});

test('non-numeric scale answers count as answered but not in the average', () => {
  const [q1] = summarizeResponses([QUESTIONS[0]], [{ q1: ['5'] }, { q1: ['not a number'] }, { q1: ['3'] }]).questions;
  assert.equal(q1.answered, 3);
  assert.equal(q1.average, 4);
});

test('a choice outside the question’s options is still counted', () => {
  const [q1] = summarizeResponses([{ id: 'q1', title: 'Color', kind: 'choice', options: ['Red', 'Blue'] }], [{ q1: ['Red'] }, { q1: ['Blue'] }, { q1: ['Green'] }]).questions;
  assert.equal(q1.choices.find(c => c.label === 'Green')?.count, 1);
});

test('topPhrases ranks common words, skipping stopwords, short words and numbers', () => {
  const phrases = topPhrases(['This product is amazing and wonderful', 'Amazing product really great', 'Product is good and useful'], 3);
  assert.ok(['amazing', 'product'].includes(phrases[0].phrase));
  assert.ok(!phrases.some(p => ['the', 'and', 'is'].includes(p.phrase)));
  assert.equal(topPhrases(['a an the to of in'], 5).length, 0);
  assert.ok(!topPhrases(['version 2 3 4 five'], 5).some(p => /^\d+$/.test(p.phrase)));
});

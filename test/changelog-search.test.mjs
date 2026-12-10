import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterReleases, groupReleasesByDate, releaseSearchText } from '../src/web/lib/release-search.ts';

const release = fields => ({ categories: ['feature'], links: [], heroImageUrl: null, highlights: [], audience: null, ...fields });
const RELEASES = [
  release({
    slug: 'the-response-inbox', title: 'The inbox, and a number you can trust',
    summary: 'The answers to a hosted form can now be read, searched and exported.',
    body: '## What changed\nAn inbox, with search and a CSV export.', releaseDate: '2026-10-29', publishedAt: '2026-10-29T00:00:00.000Z',
    highlights: ['A CSV export with the same columns as the table.'], audience: 'For developers who want the answers in their own hands.',
  }),
  release({
    slug: 'typeform-joins-google-forms', title: 'Typeform is now a creation target', summary: 'Pick Google Forms or Typeform when you describe a form.',
    body: '## What changed\nTypeform is a target now.', releaseDate: '2026-10-24', publishedAt: '2026-10-24T00:00:00.000Z',
  }),
  release({
    slug: 'the-mail-reads-properly', title: 'The mail reads properly now', summary: 'The row advertising a social account is gone.',
    body: '## What changed\nNo social row.', categories: ['improvement'], releaseDate: '2026-10-29', publishedAt: '2026-10-29T01:00:00.000Z',
  }),
];

test('the search finds what a reader expects, and a category narrows it', () => {
  const inbox = ['the-response-inbox'];
  for (const [query, category, expected, why] of [
    ['inbox', undefined, inbox, 'a remembered word finds the release that mentions it'],
    ['csv', undefined, inbox, 'the notes are searched, not only the title'],
    ['inbox csv', undefined, inbox, 'every word has to be there'],
    ['inbox typeform', undefined, [], 'a word from another release does not match'],
    ['CSV', undefined, inbox, 'case does not matter'],
    ['export csv', undefined, inbox, 'word order does not matter'],
    ['at', undefined, [], 'a word does not match a word that merely contains it'],
    ['', undefined, RELEASES.map(r => r.slug), 'an empty search returns everything'],
    ['   ', undefined, RELEASES.map(r => r.slug), 'a blank search returns everything'],
    ['', 'feature', ['the-response-inbox', 'typeform-joins-google-forms'], 'a category narrows the list'],
    ['mail', 'improvement', ['the-mail-reads-properly'], 'search and category work together'],
    ['mail', 'feature', [], 'search and category both have to match'],
    ['response inbox', undefined, inbox, 'the slug is searchable'],
  ]) {
    assert.deepEqual(filterReleases(RELEASES, query, category).map(r => r.slug), expected, `${JSON.stringify(query)}/${category}: ${why}`);
  }
  assert.match(releaseSearchText(RELEASES[0]), /the response inbox/);
});

test('the releases are grouped by day, newest day first', () => {
  const groups = groupReleasesByDate(RELEASES);
  assert.deepEqual(groups.map(group => [group.date, group.releases.length]), [['2026-10-29', 2], ['2026-10-24', 1]]);
});

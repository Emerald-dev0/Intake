import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DANIEL_QUOTE } from '../src/web/site/SiteProblem.tsx';
import { WAITLIST_WELCOME_TEXT } from '../src/modules/email/waitlist-welcome.ts';

test("the problem quote is Daniel's own words, word for word from his letter", () => {
  const letter = WAITLIST_WELCOME_TEXT.replace(/\s+/g, ' ');
  assert.ok(letter.includes(DANIEL_QUOTE), 'the home page must never put words in Daniel\'s mouth');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBranchName, checkCommitAuthor, checkCommitMessage } from '../scripts/git/policy.ts';

test('a branch named after the problem passes; main, tool-named, vague and long branches are refused', () => {
  assert.deepEqual(checkBranchName('fix/draft-retry-after-timeout'), []);
  assert.equal(checkBranchName('main').length, 1);
  assert.equal(checkBranchName('claude/cleanup').length, 1);
  assert.match(checkBranchName('chore/agent-cleanup').join(), /not the tool/);
  assert.match(checkBranchName('fix/update').join(), /doesn't say what changes/);
  assert.match(checkBranchName(`feat/${'a'.repeat(50)}`).join(), /keep it to 50/);
});

test('a short typed commit message passes; untyped, vague, long or dotted ones are refused', () => {
  assert.deepEqual(checkCommitMessage('fix: stop a draft being created twice\n'), []);
  assert.deepEqual(checkCommitMessage('feat: add typeform editing\n\nTypeform answers need the form id first.\n'), []);
  assert.equal(checkCommitMessage('update stuff').length, 1);
  assert.match(checkCommitMessage('fix: changes').join(), /too vague/);
  assert.match(checkCommitMessage('fix: stop a draft being created twice.').join(), /full stop/);
  assert.match(checkCommitMessage(`fix: ${'word '.repeat(20)}`).join(), /keep it to 72/);
  assert.match(checkCommitMessage('fix: stop a draft being created twice\nno blank line').join(), /blank line/);
});

test('AI co-authors and footers are refused, people are not', () => {
  const trailer = 'fix: stop a draft being created twice\n\nCo-Authored-By: Claude <noreply@anthropic.com>';
  assert.match(checkCommitMessage(trailer).join(), /GIT-6/);
  assert.match(checkCommitMessage('fix: stop a draft being created twice\n\nGenerated with Claude Code').join(), /GIT-6/);
  assert.deepEqual(checkCommitMessage('fix: stop a draft being created twice\n\nCo-Authored-By: Ada Lovelace <ada@example.com>'), []);
  assert.equal(checkCommitAuthor('Claude', 'noreply@anthropic.com').length, 1);
  assert.deepEqual(checkCommitAuthor('Ada Lovelace', 'ada@example.com'), []);
});

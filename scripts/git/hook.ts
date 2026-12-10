import { execSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkBranchName, checkCommitMessage, PROTECTED_BRANCHES } from './policy.ts';

function stop(title: string, problems: string[]): never {
  console.error(`\n${title}\n${problems.map(problem => `  - ${problem}`).join('\n')}\n`);
  process.exit(1);
}

function currentBranch(): string {
  return execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
}

function run(label: string, command: string): void {
  console.error(`> ${label}`);
  const result = spawnSync(command, { shell: true, stdio: 'inherit' });
  if (result.status !== 0) stop(`${label} did not pass. Fix it before pushing.`, [`Run "${command}" to see the details.`]);
}

const [mode, arg] = process.argv.slice(2);

if (mode === 'commit-msg') {
  const problems = checkCommitMessage(readFileSync(arg ?? '', 'utf8'));
  if (problems.length) stop("This commit message doesn't follow RULE.md GIT-5.", problems);
} else if (mode === 'pre-commit') {
  const branch = currentBranch();
  if (PROTECTED_BRANCHES.includes(branch)) {
    stop(`Don't commit on ${branch}.`, ['Create a branch first, for example: git switch -c fix/draft-retry-after-timeout']);
  }
} else if (mode === 'pre-push') {
  const updates = readFileSync(0, 'utf8').trim().split('\n').filter(Boolean);
  const problems: string[] = [];
  for (const line of updates) {
    const [localRef, , remoteRef] = line.split(' ');
    const target = remoteRef?.replace('refs/heads/', '') ?? '';
    if (PROTECTED_BRANCHES.includes(target)) problems.push(`Never push to ${target}. Push your branch and open a pull request.`);
    const local = localRef?.replace('refs/heads/', '') ?? '';
    if (local && local !== '(delete)') problems.push(...checkBranchName(local));
  }
  if (problems.length) stop("This push doesn't follow RULE.md GIT-1.", [...new Set(problems)]);
  run('Checks (types and code rules)', 'npm run check --silent');
  run('Tests', 'npm test --silent');
} else {
  stop('Unknown hook.', [`Got "${mode}".`]);
}

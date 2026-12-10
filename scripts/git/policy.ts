export const CHANGE_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'security'] as const;

const TYPE_GROUP = CHANGE_TYPES.join('|');
const BRANCH_RE = new RegExp(`^(${TYPE_GROUP})/([a-z0-9]+(?:-[a-z0-9]+)*)$`);
const SUBJECT_RE = new RegExp(`^(${TYPE_GROUP})(\\([a-z0-9-]+\\))?!?: (.+)$`);

const TOOL_WORDS = [
  'claude', 'anthropic', 'codex', 'openai', 'gpt', 'chatgpt', 'gemini', 'copilot', 'cursor',
  'arena', 'devin', 'windsurf', 'opencode', 'agent', 'bot', 'ai', 'llm',
];

const VAGUE_WORDS = [
  'update', 'updates', 'fix', 'fixes', 'fixed', 'change', 'changes', 'stuff', 'misc', 'wip',
  'temp', 'tmp', 'test', 'tests', 'patch', 'work', 'new', 'branch', 'edit', 'edits', 'final', 'done',
];

export const MAX_BRANCH_LENGTH = 50;
export const MAX_SUBJECT_LENGTH = 72;
export const PROTECTED_BRANCHES = ['main', 'master'];

export function checkBranchName(name: string): string[] {
  if (PROTECTED_BRANCHES.includes(name)) {
    return [`"${name}" is protected. Create a branch, for example: git switch -c fix/draft-retry-after-timeout`];
  }
  const match = BRANCH_RE.exec(name);
  if (!match) {
    return [`Branch "${name}" should look like type/what-it-fixes, all lowercase with dashes. Types: ${CHANGE_TYPES.join(', ')}.`];
  }
  const problems: string[] = [];
  const words = (match[2] ?? '').split('-');
  if (name.length > MAX_BRANCH_LENGTH) problems.push(`Branch name is ${name.length} characters; keep it to ${MAX_BRANCH_LENGTH}.`);
  const tool = words.find(word => TOOL_WORDS.includes(word));
  if (tool) problems.push(`Name the branch after the problem it solves, not the tool used ("${tool}").`);
  if (words.every(word => VAGUE_WORDS.includes(word) || /^\d+$/.test(word))) {
    problems.push(`"${match[2]}" doesn't say what changes. Name the problem, for example fix/draft-retry-after-timeout.`);
  }
  return problems;
}

const AI_NAME_RE = /(claude|anthropic|openai|chatgpt|\bgpt|gemini|copilot|cursor|codex|devin|windsurf|arena|agent|\bbot\b|\[bot\]|\bllm\b|\bai\b)/i;
const AI_TRAILER_RE = /^(co-authored-by|generated-by|signed-off-by|assisted-by|made-with):(.*)$/gim;
const AI_FOOTER_RE = /generated (with|by) .*\b(claude|chatgpt|gpt|gemini|copilot|cursor|codex|ai)\b/i;

export function isAiIdentity(nameOrEmail: string): boolean {
  return AI_NAME_RE.test(nameOrEmail);
}

function hasAiTrailer(message: string): boolean {
  for (const match of message.matchAll(AI_TRAILER_RE)) {
    if (isAiIdentity(match[2] ?? '')) return true;
  }
  return false;
}

export function checkSubject(subject: string): string[] {
  if (/^(Merge|Revert) /.test(subject)) return [];
  const match = SUBJECT_RE.exec(subject);
  if (!match) {
    return [`"${subject}" should look like "type: what changed". Types: ${CHANGE_TYPES.join(', ')}. Example: fix: stop a draft being created twice`];
  }
  const problems: string[] = [];
  const summary = match[3] ?? '';
  if (subject.length > MAX_SUBJECT_LENGTH) problems.push(`The summary line is ${subject.length} characters; keep it to ${MAX_SUBJECT_LENGTH}.`);
  if (/\.$/.test(summary)) problems.push('Leave the full stop off the end of the summary line.');
  const words = summary.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length < 2 || words.every(word => VAGUE_WORDS.includes(word))) {
    problems.push(`"${summary}" is too vague. Say what changed, for example "stop a draft being created twice".`);
  }
  return problems;
}

export function checkCommitMessage(raw: string): string[] {
  const lines = raw.split('\n').filter(line => !line.startsWith('#'));
  while (lines.length && !lines[lines.length - 1]?.trim()) lines.pop();
  const subject = (lines[0] ?? '').trim();
  if (!subject) return ['The commit message is empty.'];
  const problems = checkSubject(subject);
  if (lines.length > 1 && lines[1]?.trim() !== '') problems.push('Leave a blank line between the summary line and the details.');
  const message = lines.join('\n');
  if (hasAiTrailer(message) || AI_FOOTER_RE.test(message)) {
    problems.push('Remove AI author or "Generated with" lines. The person committing owns the change (RULE.md GIT-6).');
  }
  return problems;
}

export function checkCommitAuthor(name: string, email: string): string[] {
  return isAiIdentity(name) || isAiIdentity(email)
    ? [`The commit author "${name} <${email}>" is an AI tool. Commit as yourself (RULE.md GIT-6).`]
    : [];
}

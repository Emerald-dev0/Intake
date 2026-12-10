import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

interface Finding { file: string; line?: number; rule: string; message: string }

const files = execSync('git ls-files -co --exclude-standard', { encoding: 'utf8' })
  .split('\n')
  .filter(file => file && !file.startsWith('node_modules/'));
const present = new Set(files);
const findings: Finding[] = [];
const report = (file: string, rule: string, message: string, line?: number) => findings.push({ file, line, rule, message });

const FORBIDDEN_FILES: [RegExp, string][] = [
  [/(^|\/)\.env(\.[\w-]+)?$/, 'env files hold secrets and are never committed (only .env.example)'],
  [/^dist\/|^\.vercel\//, 'build output and tool state are never committed'],
  [/\.tsbuildinfo$/, 'build caches are never committed'],
];

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bgsk_[A-Za-z0-9]{40,}/, 'a Groq API key'],
  [/\bsk-(proj-)?[A-Za-z0-9_-]{32,}/, 'an OpenAI API key'],
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'an Anthropic API key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\bGOCSPX-[A-Za-z0-9_-]{20,}/, 'a Google OAuth client secret'],
  [/\bcalder_sk_(live|test)_[A-Za-z0-9]{16,}/, 'a Calder API key'],
  [/\bnpg_[A-Za-z0-9]{10,}/, 'a Neon database password'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
];

const CODE = /^(src|db|scripts|tools)\/.*\.(ts|tsx)$|^vite\.config\.ts$/;
const TEXT_FILE = /\.(ts|tsx|mjs|css|md|html|json|ya?ml|sql|example)$/;
const CONTROL_BYTES = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const FAKE_SECRET = /0{12,}|abcdefgh|x{12,}|example|dummy|placeholder/i;
const withoutComment = (line: string) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line.replace(/\s\/\/\s.*$/, ''));

const LINE_RULES: { applies: (file: string) => boolean; pattern: RegExp; rule: string; message: string; codeOnly?: boolean }[] = [
  { applies: f => CODE.test(f), pattern: /\bas any\b|:\s*any\b|<any>|any\[\]/, rule: 'CODE-2', message: 'no any; give it a real type', codeOnly: true },
  { applies: f => CODE.test(f), pattern: /@ts-(ignore|nocheck|expect-error)/, rule: 'CODE-2', message: "don't silence the type checker" },
  { applies: f => CODE.test(f), pattern: /^\s*(export\s+)?(const\s+)?enum\s|^\s*(export\s+)?namespace\s|constructor\([^)]*\b(public|private|protected|readonly)\s|^\s+(public|private|protected)?\s*readonly\s+\w+\s*[:?][^;]*,\s*$/, rule: 'CODE-3', message: 'Node runs this TypeScript directly; use erasable syntax only' },
  { applies: f => CODE.test(f), pattern: /\/\/\s*(TODO|FIXME|XXX|HACK)\b|\bdebugger\b/, rule: 'CODE-5', message: 'no TODOs or debugger statements in merged code' },
  { applies: f => TEXT_FILE.test(f) && !f.startsWith('db/migrations/') && f !== 'package-lock.json', pattern: /\u2014/, rule: 'TEXT-1', message: 'no em dashes; use a comma, colon or full stop' },
  { applies: f => f === 'src/web/lib/auth.ts', pattern: /localStorage|sessionStorage|document\.cookie/, rule: 'SEC-4', message: 'the session lives in an HttpOnly cookie; the browser never stores tokens' },
  { applies: f => /^src\/.*\.(ts|tsx|css)$/.test(f), pattern: /from ['"](lucide|lucide-react|@phosphor-icons|react-icons|@heroicons)|font-family:[^;]*\bInter\b/, rule: 'UI-1', message: 'icons are Hugeicons only, and Inter is not one of our fonts' },
  { applies: f => /^(src|scripts)\/.*\.(ts|tsx|css)$|^(index\.html|package\.json)$/.test(f), pattern: /fraun(?:c)es/i, rule: 'UI-1', message: 'Fraunces is banned; headlines use Satoshi bold' },
  { applies: f => /^src\/web\/styles\/.*\.css$/.test(f), pattern: /:focus(?:-visible)?\b[^{]*\{[^}]*\bborder-radius\s*:/, rule: 'UI-1', message: 'a focus style must not change border-radius; it reshapes fields and buttons on focus' },
  { applies: f => /^src\/web\/styles\/.*\.css$/.test(f), pattern: /--site-on-brand\s*:(?!\s*#fff\b)/i, rule: 'UI-1', message: 'text on the orange brand colour is white (#fff), never black' },
  { applies: f => /^src\/web\/(site\/|app\/pages\/Auth).*\.tsx$/.test(f), pattern: /<a\b[^>]*\bhref=("\/(auth|app|pricing|terms|privacy)\b|\{startHref)/, rule: 'UI-1', message: 'links between app pages use <Link to>, not <a href>; a plain link reloads the page and it blinks' },
  { applies: f => /^test\//.test(f), pattern: /readFile(Sync)?\(\s*['"`](src|\.\.\/src)\//, rule: 'TEST-2', message: "test behaviour, not the text of a source file" },
];

for (const file of files) {
  for (const [pattern, why] of FORBIDDEN_FILES) {
    if (pattern.test(file) && !file.endsWith('.env.example')) report(file, 'GIT-9', why);
  }
  if (/^(src|db|scripts)\/.*\.(js|mjs|cjs|jsx)$/.test(file)) report(file, 'CODE-1', 'TypeScript only; rename it to .ts and give it types');

  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  if (/\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|mp4|mp3|pdf)$/i.test(file)) continue;
  if (CODE.test(file) && CONTROL_BYTES.test(text)) report(file, 'CODE-7', 'raw control bytes in source; write them as escapes like \\x00');

  text.split('\n').forEach((content, index) => {
    for (const [pattern, what] of SECRET_PATTERNS) {
      const found = pattern.exec(content)?.[0];
      if (found && !FAKE_SECRET.test(found)) report(file, 'SEC-1', `looks like ${what}; remove it and rotate it`, index + 1);
    }
    for (const check of LINE_RULES) {
      if (file === 'scripts/check.ts') continue;
      if (check.applies(file) && check.pattern.test(check.codeOnly ? withoutComment(content) : content)) report(file, check.rule, check.message, index + 1);
    }
  });
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
const layer = (file: string) => file.match(/^src\/(web|shared|server|modules)\//)?.[1] ?? null;
const moduleOf = (file: string) => file.match(/^src\/modules\/([^/]+)\//)?.[1] ?? null;
const FORBIDDEN_LAYERS: Record<string, string[]> = {
  shared: ['web', 'modules', 'server'],
  modules: ['web', 'server'],
  web: ['modules', 'server'],
  server: ['web'],
};
const moduleGraph = new Map<string, Set<string>>();

for (const file of files.filter(f => CODE.test(f) || /^test\/.*\.(ts|mjs)$/.test(f))) {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const match of text.matchAll(IMPORT)) {
    const specifier = match[1] ?? '';
    const target = normalize(join(dirname(file), specifier));
    const line = text.slice(0, match.index).split('\n').length;
    if (!/\.(ts|tsx|css|json|mjs)$/.test(specifier)) report(file, 'CODE-3', `import "${specifier}" needs its file extension (.ts or .tsx)`, line);
    else if (!present.has(target)) report(file, 'CODE-3', `import "${specifier}" points at a file that doesn't exist`, line);
    const from = layer(file);
    const to = layer(target);
    if (from && to && FORBIDDEN_LAYERS[from]?.includes(to)) report(file, 'ARCH-2', `src/${from} must not import src/${to}`, line);
    const source = moduleOf(file);
    const dest = moduleOf(target);
    if (source && dest && source !== dest) {
      const edges = moduleGraph.get(source) ?? new Set<string>();
      edges.add(dest);
      moduleGraph.set(source, edges);
    }
  }
}

const visiting: string[] = [];
const done = new Set<string>();
const cycles = new Set<string>();
function walk(node: string): void {
  if (done.has(node)) return;
  const position = visiting.indexOf(node);
  if (position !== -1) {
    cycles.add([...visiting.slice(position), node].join(' -> '));
    return;
  }
  visiting.push(node);
  for (const next of moduleGraph.get(node) ?? []) walk(next);
  visiting.pop();
  done.add(node);
}
for (const node of moduleGraph.keys()) walk(node);
for (const cycle of cycles) report('src/modules', 'ARCH-3', `circular import between modules: ${cycle}`);

if (findings.length) {
  const counts = new Map<string, number>();
  for (const finding of findings) counts.set(finding.rule, (counts.get(finding.rule) ?? 0) + 1);
  console.error(`\n${findings.length} problem${findings.length === 1 ? '' : 's'} found (see RULE.md):\n`);
  for (const finding of findings) console.error(`  ${finding.file}${finding.line ? `:${finding.line}` : ''}  [${finding.rule}] ${finding.message}`);
  console.error(`\nBy rule: ${[...counts].map(([rule, count]) => `${rule} ${count}`).join(', ')}\n`);
  process.exit(1);
}
console.error(`Code rules: ${files.length} files checked, no problems.`);

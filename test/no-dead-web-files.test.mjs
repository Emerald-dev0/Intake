// Every site file must be reachable from src/web/main.tsx. A file nothing loads is old code: delete it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const ROOT = 'src/web';
const ENTRY = 'src/web/main.tsx';
const IMPORT = /(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm;

function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

test('every file in src/web is loaded by the app', () => {
  const seen = new Set();
  const stack = [ENTRY];
  while (stack.length) {
    const file = normalize(stack.pop());
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec.startsWith('.')) stack.push(join(dirname(file), spec));
    }
  }
  const dead = walk(ROOT).filter(file => /\.(tsx?|css)$/.test(file) && !seen.has(normalize(file)));
  assert.deepEqual(dead, [], `nothing loads these files; delete them:\n${dead.join('\n')}`);
});

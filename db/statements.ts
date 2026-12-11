export const NO_TRANSACTION_MARKER = '-- intake:no-transaction';

export function runsWithoutTransaction(sql: string): boolean {
  return sql.trimStart().startsWith(NO_TRANSACTION_MARKER);
}

// CREATE INDEX CONCURRENTLY refuses to run inside a transaction, and a multi-statement query is one
// implicit transaction, so these files are sent one statement at a time.
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let index = 0;
  while (index < sql.length) {
    const rest = sql.slice(index);
    const dollar = /^\$[A-Za-z_]*\$/.exec(rest);
    if (dollar) {
      const end = sql.indexOf(dollar[0], index + dollar[0].length);
      const stop = end === -1 ? sql.length : end + dollar[0].length;
      current += sql.slice(index, stop);
      index = stop;
      continue;
    }
    const char = sql[index] ?? '';
    if (char === "'" || char === '"') {
      let stop = index + 1;
      while (stop < sql.length) {
        if (sql[stop] === char && sql[stop + 1] === char) stop += 2;
        else if (sql[stop] === char) break;
        else stop += 1;
      }
      current += sql.slice(index, stop + 1);
      index = stop + 1;
      continue;
    }
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', index);
      index = end === -1 ? sql.length : end + 1;
      current += '\n';
      continue;
    }
    if (char === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

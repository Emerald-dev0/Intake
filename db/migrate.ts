import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { pool } from '../src/modules/auth/auth.ts';
import { runsWithoutTransaction, splitStatements } from './statements.ts';

const dir = fileURLToPath(new URL('./migrations', import.meta.url));

async function applyInTransaction(client: PoolClient, file: string, sql: string): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query('INSERT INTO intake_schema_migration (id) VALUES ($1)', [file]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

// Every statement in these files must be safe to run twice. An interrupted CREATE INDEX CONCURRENTLY
// leaves an invalid index that IF NOT EXISTS would skip, so drop those first.
async function applyStatementByStatement(client: PoolClient, file: string, sql: string): Promise<void> {
  const created = [...sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+([a-z0-9_]+)/gi)].map(match => match[1]);
  const invalid = await client.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE NOT i.indisvalid AND c.relname = ANY($1::text[])`,
    [created],
  );
  for (const { name } of invalid.rows) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`);
  for (const statement of splitStatements(sql)) await client.query(statement);
  await client.query('INSERT INTO intake_schema_migration (id) VALUES ($1)', [file]);
}

async function main() {
  const client = await pool.connect();
  try {
    const user = await client.query<{ present: string | null }>(`SELECT to_regclass('public."user"') AS present`);
    if (!user.rows[0]?.present) {
      throw new Error('Better Auth tables are missing. Run npm run db:migrate before npm run db:migrate:intake.');
    }
    await client.query(`CREATE TABLE IF NOT EXISTS intake_schema_migration (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort();
    for (const file of files) {
      const applied = await client.query('SELECT 1 FROM intake_schema_migration WHERE id = $1', [file]);
      if (applied.rowCount) {
        console.log(`Skipping ${file}`);
        continue;
      }
      const sql = await readFile(path.join(dir, file), 'utf8');
      if (runsWithoutTransaction(sql)) await applyStatementByStatement(client, file, sql);
      else await applyInTransaction(client, file, sql);
      console.log(`Applied ${file}`);
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Migration failed');
  process.exit(1);
});

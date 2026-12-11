import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runsWithoutTransaction, splitStatements } from '../db/statements.ts';

test('a migration opts out of the transaction only with the marker on its first line', () => {
  assert.equal(runsWithoutTransaction('-- intake:no-transaction\nDROP INDEX CONCURRENTLY IF EXISTS a;'), true);
  assert.equal(runsWithoutTransaction('CREATE TABLE a (id int);\n-- intake:no-transaction'), false);
});

test('statements split on semicolons and comments are dropped', () => {
  const sql = '-- intake:no-transaction\nDROP INDEX CONCURRENTLY IF EXISTS a; -- why\n\nCREATE INDEX CONCURRENTLY IF NOT EXISTS b ON t (c);\n';
  assert.deepEqual(splitStatements(sql), ['DROP INDEX CONCURRENTLY IF EXISTS a', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS b ON t (c)']);
});

test('semicolons inside strings, quoted names and dollar quotes stay put, and $1 is not a dollar quote', () => {
  const block = "DO $$\nBEGIN\n  IF true THEN RAISE NOTICE 'a; b'; END IF;\nEND $$";
  const sql = `SELECT 'it''s; fine';\nSELECT 1 AS "odd;name";\n${block};\nSELECT $tag$ x; y $tag$`;
  assert.deepEqual(splitStatements(sql), ["SELECT 'it''s; fine'", 'SELECT 1 AS "odd;name"', block, 'SELECT $tag$ x; y $tag$']);
  assert.deepEqual(splitStatements('SELECT $1; SELECT 2'), ['SELECT $1', 'SELECT 2']);
});

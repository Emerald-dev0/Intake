-- intake:no-transaction
-- One AI proposal, one hosted form.
--
-- Migration 039 remembered which operation wrote a form, but nothing stopped two forms
-- carrying the same source operation key: concurrent retries could both insert, and one
-- charge covered both. The key stored now binds the account, project, client operation key
-- and request content, and this unique partial index makes that binding hold in the
-- database, across processes. Forms written by hand keep a null key and are not affected.
--
-- Production risk: if duplicate non-null source_operation_key values already exist (the
-- race this closes could have made them), index creation fails and this migration stops.
-- Nothing is deleted here. Check first, and resolve duplicates by hand before rerunning:
--   SELECT source_operation_key, count(*) FROM dev_form
--    WHERE source_operation_key IS NOT NULL
--    GROUP BY source_operation_key HAVING count(*) > 1;
-- The new code also needs this index for cross-process safety, so apply it with or before
-- the deploy that starts relying on it. Until then only the in-process lock and the
-- existing-form lookup stand between concurrent retries and a duplicate.
--
-- Rollback: DROP INDEX CONCURRENTLY IF EXISTS dev_form_source_operation_key_unique;
-- The forms stay; retries simply stop being unique in the database again.

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS dev_form_source_operation_key_unique
  ON dev_form (source_operation_key)
  WHERE source_operation_key IS NOT NULL;

-- The plain lookup index from migration 039 is covered by the unique one above.
DROP INDEX CONCURRENTLY IF EXISTS dev_form_source_operation_idx;

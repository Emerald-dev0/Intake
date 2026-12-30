-- intake:no-transaction
-- One credit pack purchase, one ledger grant, and one refund reversal.
--
-- The billing service already claims each purchase once before granting, but the
-- ledger itself had no uniqueness for credit_purchase rows, so a race or a repair
-- path could insert the grant twice. These partial unique indexes make the grant
-- and its refund reversal idempotent in the database, across processes.
--
-- Production risk: if duplicate rows already exist for the same user and operation
-- key, index creation fails and this migration stops. Nothing is deleted here.
-- Check first and resolve duplicates by hand before rerunning:
--   SELECT user_id, operation_key, count(*) FROM credit_ledger
--    WHERE entry_type = 'credit_purchase'
--    GROUP BY user_id, operation_key HAVING count(*) > 1;
--
-- Rollback: DROP INDEX CONCURRENTLY IF EXISTS credit_ledger_credit_purchase_unique;
--           DROP INDEX CONCURRENTLY IF EXISTS credit_ledger_credit_refund_unique;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS credit_ledger_credit_purchase_unique
  ON credit_ledger (user_id, operation_key)
  WHERE entry_type = 'credit_purchase' AND operation_key IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS credit_ledger_credit_refund_unique
  ON credit_ledger (user_id, operation_key)
  WHERE entry_type = 'manual_adjustment' AND operation_key LIKE 'credit_refund_%';

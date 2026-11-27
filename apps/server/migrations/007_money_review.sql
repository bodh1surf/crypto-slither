-- Money review fixes.
-- 1. SOL received below the minimum deposit is refundable on request, so it is owed:
--    a liability, not equity. Rename the ledger account (postings reference its id).
UPDATE ledger_accounts
   SET code = 'liability:unclaimed_deposits:SOL', kind = 'liability'
 WHERE code = 'equity:unclaimed_deposits:SOL';

-- 2. What a withdrawal reserved in withdrawals_pending (amount sent + the fee estimate at
--    request time), so settlement clears exactly that, whatever the fee estimate was.
ALTER TABLE chain_transfers ADD COLUMN reserved_lamports NUMERIC(30, 0);
UPDATE chain_transfers t
   SET reserved_lamports = w.lamports_total
  FROM withdrawals w
 WHERE w.transfer_id = t.id;

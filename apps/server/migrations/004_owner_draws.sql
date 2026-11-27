-- Owner payouts: house revenue paid to the owner's wallet through the outbox.
ALTER TABLE chain_transfers DROP CONSTRAINT chain_transfers_kind_check;
ALTER TABLE chain_transfers ADD CONSTRAINT chain_transfers_kind_check
  CHECK (kind IN ('sweep_to_hot', 'hot_to_cold', 'withdrawal', 'owner_draw'));

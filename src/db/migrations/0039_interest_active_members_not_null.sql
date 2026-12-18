-- compat: breaking (previous release's interest fold could write NULL active_members when the decoded `active` value was non-numeric; those rows are removed here and that write is now rejected)
-- Issue #714: interest_distributions.active_members is made NOT NULL.
-- EVENT_FIELDS' `interest` entry (`['interest', 'active']`, src/stellar/events.ts)
-- names `active` as a published positional field of every real on-chain
-- `interest` event — the same catalog that explicitly flags genuinely
-- unpublished fields (`loan_vote.weight`, `loan_appr.due_time`) — so the
-- column is never legitimately absent and a NULL always meant the handler
-- failed to pass the value through.
--
-- Recompute any NULL from the raw event log: `active` is positional entry 1
-- of the `interest` data tuple.
UPDATE interest_distributions AS d
   SET active_members = (e.data->>1)::int
  FROM events AS e
 WHERE e.id = d.event_id
   AND d.active_members IS NULL
   AND e.data->>1 ~ '^\d+$';

-- Rows still NULL cannot be backfilled: no other source carries a
-- per-distribution member count (the members table is current state, not a
-- snapshot at each distribution, so deriving a count from it would write a
-- number the contract never published). Per the EVENT_FIELDS citation above
-- such rows are not real on-chain data — they are exactly the "silently
-- missed" writes this constraint exists to prevent — so they are removed
-- rather than pinned to a fabricated value. Going forward src/indexer/
-- handlers.ts rejects an `interest` event without a numeric `active` field
-- (FieldValidationError) instead of storing NULL.
DELETE FROM interest_distributions WHERE active_members IS NULL;

ALTER TABLE interest_distributions ALTER COLUMN active_members SET NOT NULL;

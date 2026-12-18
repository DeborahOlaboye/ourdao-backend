-- compat: backward-compatible
-- Issue #702: reorg_halts had no index on contract_id, so a per-contract
-- uncleared-halt lookup was a sequential scan of all uncleared rows rather
-- than a direct index seek. Multi-contract deployments (issue #289 onward)
-- can have one halt per contract coexisting in the same table; without a
-- contract_id key the old global partial index on (id DESC) cannot satisfy
-- a WHERE contract_id = $1 filter via an index seek.
--
-- Drop the old global partial index and replace it with one that leads with
-- contract_id so a per-contract lookup goes straight to the right subset.
-- DROP + CREATE is acceptable here: reorg_halts is a low-cardinality table
-- (one row per detected reorg, cleared rows included) so the recreate is
-- instantaneous at any realistic table size.
DROP INDEX IF EXISTS reorg_halts_uncleared_idx;
CREATE INDEX IF NOT EXISTS reorg_halts_uncleared_idx
    ON reorg_halts (contract_id, id DESC)
 WHERE cleared_at IS NULL;

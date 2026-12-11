-- ============================================================================
-- 021 — Where each NCM branch actually is
--
-- GET /api/v2/branches returns a `geocode` per branch ("27.668509, 83.458637")
-- and we were discarding it. Without it a buyer's tracking screen can only
-- ever be a list of words: "arrived at sorting facility" tells someone nothing
-- about whether their parcel is two towns away or in their own district.
--
-- With it, the route a parcel is actually taking can be drawn from the branches
-- it has actually reached. Every point on that map is then a fact NCM told us,
-- not an interpolation — which is the only kind of tracking map worth shipping,
-- because a buyer waits on it.
--
-- Nullable on purpose: a handful of NCM branches have no geocode, and a branch
-- with no coordinates must still be bookable. The map falls back to the
-- timeline for those rather than guessing a position.
--
-- Requires 019. Safe to re-run.
-- ============================================================================

ALTER TABLE ncm_branches ADD COLUMN IF NOT EXISTS latitude  DOUBLE PRECISION;
ALTER TABLE ncm_branches ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;

COMMENT ON COLUMN ncm_branches.latitude IS
  'Branch latitude, parsed from NCM''s `geocode` field. NULL when NCM gave none — draw no point rather than a guessed one.';
COMMENT ON COLUMN ncm_branches.longitude IS
  'Branch longitude, parsed from NCM''s `geocode` field. NULL when NCM gave none.';

-- Only rows that have both are ever plotted, so that is what the index covers.
CREATE INDEX IF NOT EXISTS idx_ncm_branches_located
  ON ncm_branches (name)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL;

-- Run `node scripts/ncm/setup.mjs sync-branches` after this to fill them in.

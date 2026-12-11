-- ============================================================================
-- 020 — Tell a real seller pin apart from a city centre
--
-- product_pickups has always held a latitude and longitude, but they mean two
-- very different things and nothing recorded which:
--
--   a point the seller actually dropped on the map, or
--   centroidFor(city) — the middle of Butwal — used when they gave none.
--
-- That difference does not matter for pricing, which only needs a rough
-- distance. It matters enormously the moment a rider is sent to collect: a map
-- link to a city centre is worse than no link, because it is confidently wrong.
--
-- Requires 019. Safe to re-run.
-- ============================================================================

-- True only when the seller dropped a pin themselves. The pickup ticket includes
-- a map link only when this is true.
ALTER TABLE product_pickups ADD COLUMN IF NOT EXISTS has_exact_pin BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN product_pickups.has_exact_pin IS
  'True when latitude/longitude came from a pin the seller dropped. False means they are the centre of the listing city, which must never be given to a rider as a location.';

-- Listings that predate this column have unknown provenance, and most were
-- created while the map picker was removed, so their coordinates are centroids.
-- Leaving the default FALSE is the safe reading: no map link rather than a wrong one.

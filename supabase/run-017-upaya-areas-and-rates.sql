-- ============================================================================
-- 017 — Upaya areas as the address source, Upaya rates as the delivery charge
--
-- Two changes, both consequences of letting Upaya own addressing and pricing:
--
--   1. Buyer and seller now PICK an Upaya area instead of us matching their
--      free text against one. The chosen area_id is stored, so there is nothing
--      left to guess at dispatch time.
--   2. The delivery charge comes from POST /order-rates instead of our own
--      distance formula, so each order records which source priced it.
--
-- Requires 016. Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- orders: where the delivery fee came from
--
-- The buyer pays exactly what Upaya quoted. When Upaya cannot be reached the
-- old distance formula prices the order instead, and that MUST be visible:
-- a fallback-priced order may have been quoted below what Upaya ends up
-- charging us, which is a margin question for ops, not a silent difference.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_rate_source TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_rate_quoted NUMERIC(10,2);

COMMENT ON COLUMN orders.delivery_rate_source IS
  'upaya = POST /order-rates priced this order; fallback = Upaya was unreachable and lib/pricing.ts priced it';
COMMENT ON COLUMN orders.delivery_rate_quoted IS
  'totalDeliveryCharge as Upaya quoted it, before any rounding. Null when priced by the fallback.';

-- Finding fallback-priced orders is the whole point of the column.
CREATE INDEX IF NOT EXISTS idx_orders_delivery_rate_source
  ON orders (delivery_rate_source)
  WHERE delivery_rate_source IS DISTINCT FROM 'upaya';

-- ---------------------------------------------------------------------------
-- product_pickups: the seller's Upaya pickup area
--
-- Chosen by the seller when listing, so a parcel collected from their door
-- needs no address matching either. The lat/lon already in this table stays:
-- it still drives city filtering, "near you" and the map, and it is the
-- fallback distance for a fallback-priced order.
-- ---------------------------------------------------------------------------
ALTER TABLE product_pickups ADD COLUMN IF NOT EXISTS upaya_area_id BIGINT;
ALTER TABLE product_pickups ADD COLUMN IF NOT EXISTS upaya_location_id BIGINT;

CREATE INDEX IF NOT EXISTS idx_product_pickups_upaya_area ON product_pickups (upaya_area_id);

-- ---------------------------------------------------------------------------
-- upaya_rate_cache: quotes we have already paid for
--
-- /order-rates costs a request against a 100-per-minute budget, and a buyer
-- re-pricing their cart would otherwise spend one on every keystroke. Rates
-- change rarely, so a quote is reused for the same destination and weight band.
--
-- Keyed by (location_id, weight_band, service_type_id, order_type): the four
-- things the request actually varies by. Weight is banded rather than exact so
-- 0.8kg and 0.9kg share one entry.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upaya_rate_cache (
  location_id      BIGINT NOT NULL,
  -- Weight rounded UP to the nearest 0.5kg, as an integer of half-kilos.
  weight_band      INTEGER NOT NULL,
  service_type_id  INTEGER NOT NULL,
  order_type       TEXT NOT NULL DEFAULT 'delivery_order',
  delivery_charge  NUMERIC(10,2) NOT NULL,
  return_charge    NUMERIC(10,2),
  target_weight    NUMERIC(10,2),
  fetched_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (location_id, weight_band, service_type_id, order_type)
);

CREATE INDEX IF NOT EXISTS idx_upaya_rate_cache_fetched ON upaya_rate_cache (fetched_at);

-- Our courier's commercial rates: server-side only.
ALTER TABLE upaya_rate_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON upaya_rate_cache FROM anon;
REVOKE ALL ON upaya_rate_cache FROM authenticated;

-- ============================================================================
-- 019 — Switch the courier to NCM (Nepal Can Move)
--
-- NCM addresses parcels by BRANCH, not by area id: an order travels from an
-- origin branch to a destination branch with the customer's street address as
-- free text. That removes the address-matching problem entirely — both ends are
-- chosen from NCM's own list, so nothing is matched after the fact.
--
-- The Upaya columns from 016/017 are left in place. They hold real history for
-- any parcel already booked, and dropping them would make those orders
-- unreadable. They can be removed once NCM is proven and no open Upaya parcel
-- remains.
--
-- Requires 018. Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- deliveries: the NCM parcel for this order
-- ---------------------------------------------------------------------------

-- NCM's own order id, returned by POST /api/v1/order/create. Our key for
-- everything: webhooks, status polling and the label all use it.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_order_id BIGINT;

-- The vref_id we sent. NCM has no search-by-reference endpoint, so this cannot
-- recover a timed-out create the way it could with the previous courier - it is
-- stored so a human can match our order to theirs in the portal.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_reference TEXT;

ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_from_branch TEXT;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_to_branch TEXT;

-- Latest NCM event (or status label when polled), plus the rank our status table
-- gives it. The rank is what lets a late or duplicated bulk event be recorded on
-- the timeline without rewinding the order.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_status TEXT;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_status_rank INTEGER;

ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_booked_at TIMESTAMPTZ;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_last_event_at TIMESTAMPTZ;

-- NCM reports the FINAL charge on delivery and on a return. Worth keeping: it is
-- what we are actually billed, against the estimate the buyer was quoted.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_delivery_charge NUMERIC(10,2);

-- Above zero makes the next attempt an explicit operator decision. NCM asks
-- vendors to "avoid duplication of order creation" and offers no way to search
-- for one, so a timed-out create can never be resolved automatically.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_booking_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_last_error TEXT;

-- One StudySwaps order is one NCM parcel. The database guard, not just app code.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_ncm_order_id
  ON deliveries (ncm_order_id)
  WHERE ncm_order_id IS NOT NULL;

-- The reconcile job's query: open parcels, oldest update first.
CREATE INDEX IF NOT EXISTS idx_deliveries_ncm_open
  ON deliveries (ncm_last_event_at)
  WHERE ncm_order_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- products: the seller's origin branch
--
-- Replaces upaya_area_id. A branch name rather than an id, because that is what
-- POST /order/create takes and what GET /vendor/assigned-branches returns.
-- ---------------------------------------------------------------------------
ALTER TABLE products ADD COLUMN IF NOT EXISTS ncm_branch TEXT;
CREATE INDEX IF NOT EXISTS idx_products_ncm_branch ON products (ncm_branch);

-- ---------------------------------------------------------------------------
-- ncm_branches: our cached copy of GET /api/v2/branches
--
-- Cached for the same reason the area list was: a booking must not depend on the
-- courier API being reachable at that moment, and both pickers read it on every
-- keystroke.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ncm_branches (
  name        TEXT PRIMARY KEY,
  district    TEXT,
  region      TEXT,
  phone       TEXT,
  -- Free text from NCM listing the areas this branch covers; what a buyer
  -- searching for their neighbourhood actually matches against.
  covered_areas TEXT,
  -- True when this is one of OUR assigned pickup branches, from
  -- GET /api/v2/vendor/assigned-branches. Only these may be an order's origin.
  is_assigned BOOLEAN NOT NULL DEFAULT FALSE,
  synced_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ncm_branches_assigned ON ncm_branches (is_assigned) WHERE is_assigned;
CREATE INDEX IF NOT EXISTS idx_ncm_branches_district ON ncm_branches (district);

-- Reference data about our courier account: server-side (service role) only.
ALTER TABLE ncm_branches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ncm_branches FROM anon;
REVOKE ALL ON ncm_branches FROM authenticated;

-- ---------------------------------------------------------------------------
-- ncm_webhook_events: everything NCM pushes to us
--
-- NCM does not retry a failed webhook, so the payload is written down before it
-- is acted on. One NCM event can name many orders, so order_ids is an array
-- rather than a single reference.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ncm_webhook_events (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  event       TEXT,
  status      TEXT,
  -- Every NCM order id the payload referred to.
  order_ids   TEXT[],
  is_test     BOOLEAN NOT NULL DEFAULT FALSE,
  payload     JSONB NOT NULL,
  applied     BOOLEAN,
  note        TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  handled_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ncm_webhook_events_received ON ncm_webhook_events (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_ncm_webhook_events_order_ids ON ncm_webhook_events USING GIN (order_ids);

-- Raw payloads carry the receiver's name, address and phone: server-side only.
ALTER TABLE ncm_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ncm_webhook_events FROM anon;
REVOKE ALL ON ncm_webhook_events FROM authenticated;

-- ---------------------------------------------------------------------------
-- ncm_rate_cache: quotes we have already paid for
--
-- NCM prices branch to branch, not by weight, so one row serves every order on
-- that route whatever is in the box — far more cacheable than a per-parcel
-- courier's quote. Keyed by the three things the request actually varies by.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ncm_rate_cache (
  from_branch   TEXT NOT NULL,
  to_branch     TEXT NOT NULL,
  delivery_type TEXT NOT NULL DEFAULT 'Door2Door',
  charge        NUMERIC(10,2) NOT NULL,
  fetched_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (from_branch, to_branch, delivery_type)
);

CREATE INDEX IF NOT EXISTS idx_ncm_rate_cache_fetched ON ncm_rate_cache (fetched_at);

-- Our courier's commercial rates: server-side only.
ALTER TABLE ncm_rate_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ncm_rate_cache FROM anon;
REVOKE ALL ON ncm_rate_cache FROM authenticated;

-- ---------------------------------------------------------------------------
-- The Pickup ticket raised for this parcel, when NCM_PICKUP_MODE=ticket.
--
-- POST /order/create has no sender address: it takes `fbranch`, a branch from our
-- assigned list. A Pickup ticket is NCM's documented route for collecting
-- somewhere else — it carries the address as free text and must name an assigned
-- branch. This records which ticket covers which parcel, so an operator chasing a
-- collection is not guessing.
-- ---------------------------------------------------------------------------
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS ncm_pickup_ticket BIGINT;

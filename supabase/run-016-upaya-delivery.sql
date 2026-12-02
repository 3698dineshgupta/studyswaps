-- ============================================================================
-- 016 — Upaya delivery integration
--
-- Adds the courier columns on `deliveries`, our cached copy of Upaya's serviceable
-- areas, and a log of every webhook Upaya sends us.
--
-- Safe to re-run: every statement is guarded.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- deliveries: the Upaya parcel for this order
-- ---------------------------------------------------------------------------

-- Upaya's tracking code (e.g. KTMURL8303-204512). Our key for everything: webhooks
-- say to use this rather than their internal order_id.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_tracking_code TEXT;

-- The order_reference_id we sent. Stored rather than re-derived, because it is the
-- keyword used to search /order-lists when a create times out and we must find out
-- whether the parcel exists before resending (the documented duplicate guard).
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_reference TEXT;

-- The resolved area_id, whether matched automatically or chosen by an operator.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_area_id BIGINT;

-- Shortlist from the address matcher when it was not confident, so the admin area
-- picker can offer the same options the matcher considered.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_area_candidates JSONB;

-- Latest Upaya status, in their hyphenated form ('dispatched-with-rider'), plus the
-- rank our status table gives it. The rank is what lets an out-of-order webhook be
-- recorded on the timeline without rewinding the order.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_status TEXT;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_status_rank INTEGER;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_hub TEXT;

ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_booked_at TIMESTAMPTZ;
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_last_event_at TIMESTAMPTZ;

-- How many times we have tried to create this parcel. Any value above zero makes the
-- next attempt search for the reference before creating, so a retry cannot produce a
-- second parcel and a second pickup.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_booking_attempts INTEGER NOT NULL DEFAULT 0;

-- Last failure, shown in the admin dispatch queue.
ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS upaya_last_error TEXT;

-- One StudySwaps order is one Upaya parcel. This is the guard that makes booking
-- idempotent at the database level, not just in application code.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deliveries_upaya_tracking_code
  ON deliveries (upaya_tracking_code)
  WHERE upaya_tracking_code IS NOT NULL;

-- The reconcile job's query: open parcels, oldest update first.
CREATE INDEX IF NOT EXISTS idx_deliveries_upaya_open
  ON deliveries (upaya_last_event_at)
  WHERE upaya_tracking_code IS NOT NULL;

-- ---------------------------------------------------------------------------
-- upaya_areas: our cached copy of GET /locations
--
-- Refreshed daily (the docs ask for it) by the reconcile job with syncAreas, or from
-- the admin tools. Cached because an area id is required to create any parcel, and a
-- booking must not depend on the courier API being reachable at that moment.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS upaya_areas (
  area_id       BIGINT PRIMARY KEY,
  area_name     TEXT NOT NULL,
  -- Upaya's own "Area, City" string; what the address matcher scores against.
  search_title  TEXT,
  location_id   BIGINT NOT NULL,
  location_name TEXT,
  hub_name      TEXT,
  synced_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upaya_areas_location ON upaya_areas (location_id);
CREATE INDEX IF NOT EXISTS idx_upaya_areas_synced ON upaya_areas (synced_at);

-- Reference data about our own courier account: no customer data, but nothing in the
-- browser needs it either, so it stays server-side (service role) only.
ALTER TABLE upaya_areas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON upaya_areas FROM anon;
REVOKE ALL ON upaya_areas FROM authenticated;

-- ---------------------------------------------------------------------------
-- upaya_webhook_events: everything Upaya pushes to us
--
-- Upaya never resends a failed webhook, so the payload is written down before it is
-- acted on. This is the record that shows what we were told and when, including for a
-- tracking code we do not recognise, and it is what a support ticket is built from.
--
-- No unique constraint on (tracking_code, status): the same status legitimately
-- repeats (three delivery attempts all report on-field-failed-delivery). Duplicate
-- handling is done in code, where it can tell a repeat from a genuine recurrence.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS upaya_webhook_events (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tracking_code TEXT,
  update_type   TEXT,
  status        TEXT,
  -- Staging "Send test event" payloads are logged but never applied to a real order.
  is_test       BOOLEAN NOT NULL DEFAULT FALSE,
  payload       JSONB NOT NULL,
  order_id      UUID REFERENCES orders(id) ON DELETE SET NULL,
  applied       BOOLEAN,
  note          TEXT,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  handled_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_upaya_webhook_events_tracking ON upaya_webhook_events (tracking_code, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_upaya_webhook_events_received ON upaya_webhook_events (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_upaya_webhook_events_order ON upaya_webhook_events (order_id);

-- Raw courier payloads carry the receiver's name, address and phone: server-side only.
ALTER TABLE upaya_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON upaya_webhook_events FROM anon;
REVOKE ALL ON upaya_webhook_events FROM authenticated;

-- ============================================================================
-- 018 — Seller-declared parcel weight, and seller-paid delivery
--
-- Two things sellers now control per listing:
--
--   1. The parcel's weight. Upaya prices by weight, and until now it was guessed
--      from the category, so every quote was an approximation the seller had no
--      say in. The person holding the item is the only one who knows.
--
--   2. Who pays for delivery. A seller can offer free delivery to win a sale on
--      a bigger item: the buyer pays only the listed price plus the platform fee,
--      and the courier's charge comes out of the seller's earnings.
--
-- Requires 017. Safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- products
-- ---------------------------------------------------------------------------

-- Kilograms, as the seller declares them. Nullable because listings created
-- before this existed have none; those keep falling back to the category
-- estimate in lib/upaya/service.ts.
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(6,2);

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_weight_kg_sane;
ALTER TABLE products ADD CONSTRAINT products_weight_kg_sane
  CHECK (weight_kg IS NULL OR (weight_kg > 0 AND weight_kg <= 200));

COMMENT ON COLUMN products.weight_kg IS
  'Parcel weight in kg, declared by the seller. Upaya prices by weight; the hub re-weighs and bills on the higher of actual and volumetric.';

-- Who pays the courier for this listing.
--   BUYER  — the default and the normal case: delivery is added at checkout.
--   SELLER — the seller absorbs it, so the buyer pays only the item and the
--            platform fee. Shown to buyers as free delivery.
ALTER TABLE products ADD COLUMN IF NOT EXISTS delivery_paid_by TEXT NOT NULL DEFAULT 'BUYER';

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_delivery_paid_by_valid;
ALTER TABLE products ADD CONSTRAINT products_delivery_paid_by_valid
  CHECK (delivery_paid_by IN ('BUYER', 'SELLER'));

-- Buyers filter and sort on free delivery, so it needs to be cheap to find.
CREATE INDEX IF NOT EXISTS idx_products_free_delivery
  ON products (delivery_paid_by)
  WHERE delivery_paid_by = 'SELLER';

-- ---------------------------------------------------------------------------
-- orders — what was actually applied, and what the seller actually earns
--
-- Seller earnings were recomputed from subtotal in five separate places
-- (payment confirmation, wallet balance, wallet release, the seller dashboard
-- and the listing form). That was survivable while the formula was always
-- "subtotal minus commission". Once the seller can also absorb the delivery
-- charge, five copies of the rule is five chances to disagree about real money,
-- so the figure is settled once when the order is created and stored here.
--
-- The money paths read seller_net when it is present and fall back to the old
-- formula for orders placed before this migration.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_paid_by TEXT NOT NULL DEFAULT 'BUYER';

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_delivery_paid_by_valid;
ALTER TABLE orders ADD CONSTRAINT orders_delivery_paid_by_valid
  CHECK (delivery_paid_by IN ('BUYER', 'SELLER'));

-- What the seller gave up so the buyer could have free delivery. 0 on a normal order.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS seller_delivery_cost NUMERIC(10,2) NOT NULL DEFAULT 0;

-- The authoritative seller payout for this order: subtotal, less commission,
-- less any delivery the seller agreed to absorb. Never negative.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS seller_net NUMERIC(10,2);

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_seller_net_sane;
ALTER TABLE orders ADD CONSTRAINT orders_seller_net_sane
  CHECK (seller_net IS NULL OR seller_net >= 0);

COMMENT ON COLUMN orders.seller_net IS
  'Authoritative seller payout. Set when the order is created; null on orders predating migration 018, which fall back to subtotal minus commission.';

-- Finding orders where the seller subsidised delivery, for margin review.
CREATE INDEX IF NOT EXISTS idx_orders_seller_paid_delivery
  ON orders (created_at DESC)
  WHERE delivery_paid_by = 'SELLER';

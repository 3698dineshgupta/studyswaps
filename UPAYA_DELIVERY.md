# Upaya delivery integration

StudySwaps books Upaya to carry parcels the last leg, from us to the buyer. This is the setup and
operations guide. For how the code is laid out, start at [src/lib/upaya/](src/lib/upaya/) — every
module has a header explaining what it owns and why.

## Where Upaya collects from

There are two modes, set by `UPAYA_PICKUP_MODE`. **Read the next section before switching to `seller`.**

### `account` (the default)

Upaya collects from **StudySwaps' own registered address** on your account schedule, and you bring the
item in from the seller yourself.

| Leg | Who |
| --- | --- |
| Seller → StudySwaps | us (the seller marks the order `PICKED_UP`) |
| StudySwaps → buyer | Upaya, booked automatically when the order reaches `PICKED_UP` |

This is the default because it is the only arrangement the published v1 reference guarantees: every
address field `/add-order` documents is `receiver_*`, and the FAQ says *"pickups follow your account's
schedule"*.

### `seller`

Upaya collects from the **seller's door**, so the seller never travels. One order, one charge.

The pickup point is the private map pin the seller dropped when listing the item (`product_pickups`,
already what delivery is priced from), falling back to their profile location. Their name, phone and
address go to the carrier only — buyer and seller still never see each other's details.

## The pickup field names, and why they are not hardcoded

Upaya have confirmed an order can carry its own pickup address. The **v1 reference does not document
the fields that carry it**, so they live in configuration rather than in code.

This is not excessive caution. Their API is Laravel, and **a field name Laravel does not know has no
validation rules, so it is dropped in silence.** Get the name wrong and you get:

- HTTP 200
- a real tracking code
- a rider at *your* address while the seller waits at home
- no error anywhere

That failure is invisible until a seller complains, and by then real parcels are involved. So:

1. `UPAYA_PICKUP_MODE=seller` **refuses to book** until the field names are configured. It will not
   quietly fall back to collecting from us.
2. There is a probe that makes Upaya's own validator tell you the names.

### Run the probe

```bash
curl -X POST https://your-domain/api/admin/delivery/upaya \
  -H 'Content-Type: application/json' -d '{"action":"probe-pickup"}'
```

It tries nine candidate prefixes (`sender`, `pickup`, `from`, `origin`, `vendor`, …). Each probe sends
an order that is **deliberately invalid** — `receiver_name` is omitted — so Upaya must reject it, and
*"if any order is invalid, the whole request is rejected and nothing is created"*. No parcel, no pickup,
no charge. Safe on production, though staging is tidier.

What it reads is the rest of the `errors[]` array. Each probe sends its candidate fields values that
cannot be valid (`area_id: 0`, empty strings), so a field Upaya really validates names itself in the
response. Then:

```bash
UPAYA_PICKUP_MODE=seller
UPAYA_PICKUP_FIELD_PREFIX=sender   # whatever the probe reported
```

Use `UPAYA_PICKUP_FIELD_MAP` instead if the naming isn't a plain prefix.

### If the probe comes back inconclusive

It reports that honestly rather than recommending a guess. A pickup field that exists but carries no
validation rules is invisible to this method. In that case get the names from your account manager:

> Which exact fields in `POST /add-order` carry the pickup address and its area id?

### Verify before you trust it

The probe proves Upaya *validates* the field, not that it *routes* on it. Book one staging order with
`UPAYA_PICKUP_MODE=seller` and open it in the Upaya portal — the pickup address shown must be the
seller's, not yours. `/track-order` won't tell you: it only returns `receiver_*`.

### The fallback, if per-order pickup turns out not to exist

`return_order` is documented as *"collect a parcel from a customer and bring it to you"*, so seller-door
collection can also be done as two orders: a `return_order` for the seller's address, then a
`delivery_order` for the buyer's. Two tracking codes and two charges, but entirely within documented
fields. Not built — say the word if the probe and your account manager both come back empty.

Every parcel is **prepaid**: the buyer pays through eSewa before anything ships, so `cod_amount` is
always `0` and no rider is ever asked to collect cash. `product_price` carries the declared value,
which is what a loss or damage claim is settled against.

## Setup

### 1. Run the migration

```
supabase/run-016-upaya-delivery.sql   # courier columns, area cache, webhook log
supabase/run-017-upaya-areas-and-rates.sql  # rate source columns, pickup areas, rate cache
```

Adds the `upaya_*` columns on `deliveries`, the `upaya_areas` cache and the `upaya_webhook_events` log.
Safe to re-run.

### 2. Environment variables

See the Upaya block in [.env.example](.env.example). The ones that matter:

| Variable | Notes |
| --- | --- |
| `UPAYA_API_KEY` | 32 characters, from the portal's Profile → API Key. **Server-side only** — it can create real pickups. Staging and production keys are not interchangeable. |
| `UPAYA_ENVIRONMENT` | `staging` or `production`. **Defaults to staging**, so going live is always a deliberate act. |
| `UPAYA_SERVICE_TYPE_ID` | `3` = Door To Door Delivery. Only the types in your contract are accepted. |
| `UPAYA_CATEGORY_MAP` | JSON mapping our category slugs to Upaya's `product_category_id`. The real list is account-specific — fetch it with `GET /api/admin/delivery/upaya?categories=1`. |
| `UPAYA_WEBHOOK_TOKEN` | 32+ random characters. Upaya does not sign its webhooks, so **the secret is the URL path**. |

Generate the webhook token with:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

### 3. Cache the serviceable areas

Upaya addresses parcels by an integer `area_id`, so the area list has to be on hand before anything can
be booked:

```bash
curl -X POST https://your-domain/api/admin/delivery/upaya \
  -H 'Content-Type: application/json' -d '{"action":"sync-areas"}'
```

(Signed in as an admin. The docs ask for a daily refresh — the cron job below does it.)

### 4. Register the webhook

```bash
curl -X POST https://your-domain/api/admin/delivery/upaya \
  -H 'Content-Type: application/json' -d '{"action":"set-webhook"}'
```

This calls `PUT /update-webhook` with `https://your-domain/api/delivery/upaya/webhook/<token>`. One URL
per account; it replaces any previous one. You can also paste it into Profile → WebHook Setup.

### 5. Schedule the catch-up job

**This is not optional.** Upaya never retries a failed webhook: *"If your server is down or returns an
error, that event is not resent."* One deploy during a delivery is enough to leave a parcel stuck and a
seller's earnings held after a real delivery.

Hourly, and once a day with `syncAreas`:

```bash
curl -X POST https://your-domain/api/delivery/upaya/reconcile \
  -H "x-internal-secret: $INTERNAL_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"staleHours":2,"limit":50,"syncAreas":true}'
```

### 6. Test on staging, then switch

Upaya only sends test webhook events to staging URLs. Run the portal's **Send test event** against a
staging deploy and confirm the delivery log shows success. Test events are logged but never applied to a
real order (both the `test: true` field and the `X-Upaya-Test` header are honoured).

Only then set `UPAYA_ENVIRONMENT=production`, with the production key and webhook URL.

## Addresses come from Upaya's list

Buyer and seller both **pick an Upaya area** rather than typing a free-text address:

- buyer at checkout — [AreaPicker](src/components/checkout/AreaPicker.tsx) in the delivery step
- seller when listing — the same picker, for the pickup area

Both search [/api/delivery/areas](src/app/api/delivery/areas/route.ts), which serves our cached
`upaya_areas` table (not Upaya), so the picker works during an outage and costs nothing against the
100-per-minute budget. The chosen `area_id` is stored on the order and on `product_pickups`.

**This is what removed the guesswork.** The text matcher described below is now a legacy path, used
only for orders and listings created before the pickers existed. New ones carry an exact `area_id`, so
there is no "New or Old Baneshwor?" question and no admin queue.

Only `areaId` is trusted from the browser. The destination `location_id` a rate is quoted against is
always re-read server-side from `upaya_areas`, so nobody can nominate a cheaper destination than the
one their parcel is going to. The map pin is still collected, but it no longer addresses the parcel —
it drives the distance shown on screen, city filtering, and the fallback price.

## The delivery charge comes from Upaya

The buyer pays Upaya's `totalDeliveryCharge` for their area, **passed through exactly — no markup**.
[rate.ts](src/lib/upaya/rate.ts) owns this.

Quotes are cached in `upaya_rate_cache` by destination and weight band (weight rounded *up* to the
next half kilo, so a band never under-quotes what is in it), because a buyer re-pricing a cart would
otherwise spend a request per keystroke.

Weight is estimated from the listing's category — listings don't record one and Upaya requires it.
Remember the quote is not a guarantee: *"the final charge uses the weight measured at our hub"*, and
*"the higher of actual and volumetric weight."*

### When Upaya can't be reached

In order of preference:

1. a **stale cached quote** for that area — an old real price beats a guess at it
2. the **old distance formula** (Rs 150 up to 10 km, +Rs 25/km), and the order is stamped
   `delivery_rate_source = 'fallback'` plus a Telegram alert

A sale is never blocked. But a fallback-priced order may have been quoted *below* what Upaya later
bills you, so find them and check the margin:

```sql
SELECT order_number, delivery_charge, created_at
FROM orders
WHERE delivery_rate_source IS DISTINCT FROM 'upaya'
ORDER BY created_at DESC;
```

There's a partial index on exactly that predicate.

## The area-matching problem (legacy orders only)

Checkout gives us a free-text address from OpenStreetMap plus coordinates. Upaya needs an `area_id`, and
nothing in their API maps coordinates to an area. So [areas.ts](src/lib/upaya/areas.ts) matches the
address text against the cached area list.

**It is deliberately conservative.** A wrong `area_id` does not fail loudly — it sends a real parcel to
the wrong part of Nepal. So the matcher refuses to decide unless:

- every word of the area's name appears in the address, and
- the winner is clearly ahead of the runner-up, and
- the address's city agrees with the area's hub (so "Baneshwor, Kathmandu" can never match a Butwal
  area, even though both cities have a Thamel).

When it is not confident the order **waits in the admin dispatch queue** and ops is pinged on Telegram
to pick the area. Expect this regularly at first; it gets rarer as you learn which areas your buyers are
actually in.

## Operations

`GET /api/admin/delivery/upaya` is the dispatch queue: parcels waiting to be booked, parcels that need
an area chosen, and bookings that failed. Roles: `LOGISTICS_ADMIN`, `SUPPORT_AGENT` (plus `ADMIN` and
`SUPER_ADMIN`).

`POST /api/admin/delivery/upaya` with an `action`:

| Action | What it does |
| --- | --- |
| `book` | Book or retry a parcel. Pass `areaId` to resolve an ambiguous address; optional `weightKg`, `categoryId`. |
| `probe-pickup` | Ask Upaya's validator which pickup field names it knows. Creates nothing. |
| `refresh` | Pull live status for one order from `/track-order` and apply it. |
| `sync-areas` | Refresh the cached location and area list. |
| `set-webhook` | Register our webhook URL with Upaya. |
| `comment` | Send Upaya operations a note about a parcel. Their replies arrive as comment webhooks. |
| `rate` | Price check against `/order-rates`. |
| `update-cod` | Correct a COD amount (only possible while `unassigned-pickup`). |

### What the API cannot do

- **Cancel an order.** *"Not yet. Raise a ticket with the tracking code."* There is deliberately no
  cancel button, because there is no endpoint behind it.
- **Change an address after creation.** Add an order comment or raise a ticket, before pickup.
- **Choose a pickup time per order.** Pickups follow the account schedule.

## Safety properties, and where they come from

The Upaya docs list several things any receiver must cope with. Each is handled in one place:

| Their warning | Our answer |
| --- | --- |
| *"`/add-order` does not detect duplicates"* — a retried timeout creates two parcels and two pickups | The transport **never** retries a write. On a timeout, [service.ts](src/lib/upaya/service.ts) searches `/order-lists` for our reference and confirms each hit's `refId` through `/track-order` before adopting it. The reference is persisted *before* the create call so recovery is always possible. |
| *"Duplicates are possible"* on webhooks | Re-handling the same `tracking_code` + status is a no-op. |
| *"Order of events is not guaranteed"* | Every status has a rank; a late event is logged on the timeline but never rewinds the order. |
| *"New statuses can be added... don't fail"* | An unrecognised status is inert: recorded, never acted on. It cannot deliver, cancel or return an order by accident. |
| *"Not signed yet... treat the webhook as a hint. For money-related actions, confirm with `/track-order`  first"* | Releasing the seller's held earnings calls `/track-order` and only proceeds if Upaya itself says `delivered`. If the check cannot be completed the money stays held and ops is told. |
| *"Exclude the webhook route from your login, CSRF and bot protection"* | Exempted explicitly in [src/middleware.ts](src/middleware.ts). |
| Rate limit: 100 requests/minute | A per-instance throttle spaces our own calls out, and 429s are retried honouring `Retry-After`. |

One consequence worth stating plainly: because Upaya webhooks are unsigned, anyone who learns the
webhook URL can post to it. That is why the URL is the secret, why the token is compared in constant
time, and why **no money moves on a webhook's word alone**.

## Behaviour change to be aware of

Once a parcel has an Upaya tracking code, the seller can no longer hand-set `IN_TRANSIT`,
`OUT_FOR_DELIVERY` or `DELIVERED` — those come from the courier. Previously a seller could mark their
own order delivered, which released their own held earnings. StudySwaps staff can still override any
status through the admin tools.

## Tests

```bash
npx jest tests/upaya
```

Covers the status model (including the duplicate, out-of-order and unknown-status rules), the address
matcher (especially what it refuses to decide), field preparation against every documented limit, and
the transport's retry policy.

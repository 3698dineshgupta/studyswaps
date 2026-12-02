#!/usr/bin/env node
/**
 * Upaya go-live runner.
 *
 *   node scripts/upaya/setup.mjs all            # sync areas, list categories, probe pickup, set webhook
 *   node scripts/upaya/setup.mjs sync-areas     # refresh our cached copy of /locations
 *   node scripts/upaya/setup.mjs probe-pickup   # ask Upaya which pickup field names it validates
 *   node scripts/upaya/setup.mjs set-webhook    # PUT /update-webhook with our secret path
 *   node scripts/upaya/setup.mjs categories     # the account's real product category list
 *   node scripts/upaya/setup.mjs rate <locationId> [weightKg]
 *
 * NOTHING HERE CREATES A PARCEL. Reads are reads; `sync-areas` writes only to our own cache;
 * `set-webhook` only registers a URL; and every `probe-pickup` request is built to be rejected by
 * Upaya's validator, so no order can come out of it. Safe to run against production.
 *
 * This exists because the equivalent admin endpoints require a signed-in admin session, which a
 * terminal does not have. The running app uses src/lib/upaya/* for all of this; the handful of calls
 * are repeated here deliberately so an operator needs nothing but node and .env.local.
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const BASE_URLS = {
  production: 'https://portal-api.upaya.com.np/api/v1/client',
  staging: 'https://staging-api.upaya.com.np/api/v1/client',
}

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\s*[A-Z_][A-Z0-9_]*=/.test(l))
    .map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
    }),
)

const ENVIRONMENT = env.UPAYA_ENVIRONMENT === 'production' ? 'production' : 'staging'
const BASE = (env.UPAYA_BASE_URL || '').trim() || BASE_URLS[ENVIRONMENT]
const KEY = (env.UPAYA_API_KEY || '').trim()
const SERVICE_TYPE_ID = Number(env.UPAYA_SERVICE_TYPE_ID || 3)
const CATEGORY_ID = Number(env.UPAYA_DEFAULT_CATEGORY_ID || 1)

const [cmd, ...rest] = process.argv.slice(2)

const HELP = `
Commands:
  all            sync areas, list categories, probe pickup fields, register the webhook
  sync-areas     refresh our cached copy of GET /locations  (required before anything works)
  probe-pickup   ask Upaya which pickup field names it validates  (creates nothing)
  set-webhook    register our webhook URL with Upaya
  categories     the account's real product category list
  rate <locationId> [weightKg]   price check against POST /order-rates

Readiness check:  node scripts/upaya/doctor.mjs
`

// Help must work with no credentials at all — it is the first thing anyone runs.
if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(HELP)
  process.exit(0)
}

if (!KEY) {
  console.error('\nUPAYA_API_KEY is empty in .env.local - nothing can be run yet.')
  console.error('Get it from the Upaya portal: Profile -> API Key -> Copy.\n')
  process.exit(1)
}

const db = () =>
  createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

/** One Upaya call. Returns { ok, status, body, text }; never throws on an HTTP error. */
async function call(path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'X-API-Key': KEY,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await res.text()
    let parsed = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    return { ok: res.ok, status: res.status, body: parsed, text }
  } catch (err) {
    return { ok: false, status: 0, body: null, text: err?.message ?? 'network error' }
  }
}

const details = (r) => (r.body?.errors ?? []).map((e) => e?.detail || e?.title || '').filter(Boolean)

/* ---------------------------------------------------------------- *
 * sync-areas
 * ---------------------------------------------------------------- */

async function syncAreas() {
  console.log('\n-- sync-areas --')
  const r = await call('/locations')
  if (!r.ok) {
    console.error(`FAILED: HTTP ${r.status} ${details(r)[0] ?? r.text.slice(0, 200)}`)
    if (r.status === 401) console.error('A 401 usually means the key is for the other environment.')
    return false
  }

  const locations = Array.isArray(r.body?.data) ? r.body.data : []
  const rows = []
  for (const loc of locations) {
    const locationId = Number(loc?.id)
    if (!Number.isFinite(locationId)) continue
    const hubName = String(loc?.hubName ?? loc?.hub ?? '')
    for (const area of loc?.areas ?? []) {
      const areaId = Number(area?.id)
      if (!Number.isFinite(areaId)) continue
      rows.push({
        area_id: areaId,
        area_name: String(area?.name ?? ''),
        search_title: String(area?.searchTitle ?? `${area?.name ?? ''}, ${hubName}`).trim(),
        location_id: locationId,
        location_name: String(loc?.name ?? ''),
        hub_name: hubName,
        synced_at: new Date().toISOString(),
      })
    }
  }

  console.log(`Upaya returned ${locations.length} locations / ${rows.length} areas.`)
  if (!rows.length) {
    console.error('FAILED: no areas returned - nothing written.')
    return false
  }

  const client = db()
  const stamp = rows[0].synced_at
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await client.from('upaya_areas').upsert(rows.slice(i, i + 500), { onConflict: 'area_id' })
    if (error) {
      console.error(`FAILED writing areas: ${error.message}`)
      return false
    }
  }
  // Areas the account can no longer deliver to must not stay bookable.
  const { data: removed } = await client.from('upaya_areas').delete().lt('synced_at', stamp).select('area_id')
  console.log(`Stored ${rows.length} areas; removed ${removed?.length ?? 0} withdrawn ones.`)
  console.log('Sample:', rows.slice(0, 5).map((a) => `${a.area_id} ${a.search_title}`).join(' | '))
  return true
}

/* ---------------------------------------------------------------- *
 * probe-pickup
 * ---------------------------------------------------------------- */

const PREFIXES = ['sender', 'pickup', 'from', 'origin', 'vendor', 'shipper', 'collection', 'source', 'consignor']

const fieldsFor = (p) => ({
  name: `${p}_name`,
  contact: `${p}_contact`,
  address: `${p}_address`,
  landmark: `${p}_landmark`,
  areaId: `${p}_area_id`,
})

async function probePickup() {
  console.log('\n-- probe-pickup --')
  console.log('Each request deliberately omits receiver_name so Upaya MUST reject it.')
  console.log('"If any order is invalid, the whole request is rejected and nothing is created."\n')

  const results = []
  for (const prefix of PREFIXES) {
    const f = fieldsFor(prefix)
    const r = await call('/add-order', {
      method: 'POST',
      body: {
        orders: [
          {
            // receiver_name intentionally absent
            receiver_contact: '9800000000',
            receiver_address: 'Probe - not a real order',
            area_id: 1,
            service_type_id: SERVICE_TYPE_ID,
            product_category_id: CATEGORY_ID,
            product_price: 1,
            cod_amount: 0,
            weight: 1,
            order_type: 'delivery_order',
            // Values that cannot be valid, so a field Upaya knows must complain by name.
            [f.name]: '',
            [f.contact]: '',
            [f.address]: '',
            [f.areaId]: 0,
          },
        ],
      },
    })

    if (r.ok) {
      console.error(`\nSTOP: the "${prefix}" probe was ACCEPTED (HTTP ${r.status}).`)
      console.error('It was built to be rejected, so a real parcel may now exist.')
      console.error('Check /order-lists and raise a ticket with Upaya quoting the time of this request.')
      console.error(JSON.stringify(r.body, null, 2).slice(0, 800))
      process.exit(2)
    }

    const msgs = details(r)
    const names = [f.name, f.contact, f.address, f.landmark, f.areaId]
    const joined = msgs.join(' | ')
    const recognised = names.filter((n) => new RegExp(`\\b${n}\\b`).test(joined))
    results.push({ prefix, recognised, areaIdOk: recognised.includes(f.areaId), msgs })

    console.log(
      `${prefix.padEnd(11)} HTTP ${r.status}  ${recognised.length ? `RECOGNISED: ${recognised.join(', ')}` : 'no pickup field validated'}`,
    )
  }

  const best = [...results].sort((a, b) =>
    a.areaIdOk !== b.areaIdOk ? (a.areaIdOk ? -1 : 1) : b.recognised.length - a.recognised.length,
  )[0]

  console.log('')
  if (best?.recognised.length) {
    console.log(`RESULT: Upaya validated ${best.recognised.join(', ')}`)
    console.log('Set in .env.local:')
    console.log(`  UPAYA_PICKUP_FIELD_PREFIX=${best.prefix}`)
    console.log('  UPAYA_PICKUP_MODE=seller')
    console.log('\nThen book ONE order and confirm in the Upaya portal that the pickup address shows')
    console.log("the seller's address, not yours. /track-order will not tell you - it only returns receiver_*.")
  } else {
    console.log('RESULT: inconclusive. No candidate pickup field was validated.')
    console.log('That does NOT prove the feature is absent: a field with no validation rules is')
    console.log('invisible to this method. Ask your account manager:')
    console.log('  "Which exact fields in POST /add-order carry the pickup address and its area id?"')
    console.log('Leaving UPAYA_PICKUP_FIELD_PREFIX empty is safe - seller pickup simply stays off.')
    console.log('\nValidation messages from the last probe, for reference:')
    for (const m of results.at(-1)?.msgs.slice(0, 5) ?? []) console.log(`  - ${m}`)
  }
  return true
}

/* ---------------------------------------------------------------- *
 * set-webhook / categories / rate
 * ---------------------------------------------------------------- */

async function setWebhook() {
  console.log('\n-- set-webhook --')
  const token = (env.UPAYA_WEBHOOK_TOKEN || '').trim()
  const site = (env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')
  if (token.length < 16) {
    console.error('FAILED: UPAYA_WEBHOOK_TOKEN is missing or under 16 characters.')
    return false
  }
  if (!/^https:\/\//i.test(site)) {
    console.error(`FAILED: NEXT_PUBLIC_APP_URL is "${site || '(unset)'}". Upaya needs a public https URL.`)
    console.error('Set it to your deployed domain before registering the webhook.')
    return false
  }
  const r = await call('/update-webhook', {
    method: 'PUT',
    body: { webhook_url: `${site}/api/delivery/upaya/webhook/${token}` },
  })
  if (!r.ok) {
    console.error(`FAILED: HTTP ${r.status} ${details(r)[0] ?? r.text.slice(0, 200)}`)
    return false
  }
  console.log(`Registered: ${site}/api/delivery/upaya/webhook/<token>`)
  console.log(r.body?.data?.message ?? 'Upaya accepted the webhook URL.')
  return true
}

async function categories() {
  console.log('\n-- categories --')
  const r = await call('/productCategories')
  if (!r.ok) {
    console.error(`FAILED: HTTP ${r.status} ${details(r)[0] ?? r.text.slice(0, 200)}`)
    return false
  }
  const rows = Object.entries(r.body?.data?.productCategories ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]))
  if (!rows.length) {
    console.log('Upaya returned no categories.')
    return true
  }
  for (const [id, name] of rows) console.log(`  ${String(id).padStart(4)}  ${name}`)
  console.log(`\n${rows.length} categories. Map our slugs onto these in UPAYA_CATEGORY_MAP, e.g.`)
  console.log('  UPAYA_CATEGORY_MAP={"books":15,"electronics":5,"clothing":1}')
  return true
}

async function rate(locationId, weightKg) {
  console.log('\n-- rate --')
  if (!Number.isFinite(locationId)) {
    console.error('Usage: node scripts/upaya/setup.mjs rate <locationId> [weightKg]')
    return false
  }
  const weight = Number.isFinite(weightKg) ? weightKg : 1
  const r = await call('/order-rates', {
    method: 'POST',
    // length/breadth/height must be PRESENT as null. Omitting them answers 401
    // `Undefined array key "length"` — see the note in src/lib/upaya/service.ts getRate().
    body: {
      location_id: locationId,
      initial_weight: weight,
      service_type_id: SERVICE_TYPE_ID,
      order_type: 'delivery_order',
      length: null,
      breadth: null,
      height: null,
    },
  })
  if (!r.ok) {
    console.error(`FAILED: HTTP ${r.status} ${details(r)[0] ?? r.text.slice(0, 200)}`)
    return false
  }
  const d = r.body?.data ?? {}
  console.log(`location ${locationId} @ ${weight}kg`)
  console.log(`  delivery charge : Rs. ${d.totalDeliveryCharge}`)
  console.log(`  return charge   : Rs. ${d.totalReturnCharge}`)
  console.log(`  priced weight   : ${d.targetWeight}`)
  console.log('\nThis is the number a buyer is charged, passed through exactly.')
  console.log('It is an estimate: the final charge uses the weight measured at the hub.')
  return true
}

/* ---------------------------------------------------------------- *
 * main
 * ---------------------------------------------------------------- */

console.log(`\nUpaya ${ENVIRONMENT.toUpperCase()}  ${BASE}`)
if (ENVIRONMENT === 'production') console.log('Running against PRODUCTION. No command here creates a parcel.')

let fine = true
switch (cmd) {
  case 'all':
    fine = (await syncAreas()) && fine
    fine = (await categories()) && fine
    fine = (await probePickup()) && fine
    fine = (await setWebhook()) && fine
    break
  case 'sync-areas':
    fine = await syncAreas()
    break
  case 'probe-pickup':
    fine = await probePickup()
    break
  case 'set-webhook':
    fine = await setWebhook()
    break
  case 'categories':
    fine = await categories()
    break
  case 'rate':
    fine = await rate(Number(rest[0]), Number(rest[1]))
    break
  default:
    console.error(`Unknown command "${cmd}".`)
    console.log(HELP)
    process.exit(1)
}

console.log('')
process.exit(fine ? 0 : 1)

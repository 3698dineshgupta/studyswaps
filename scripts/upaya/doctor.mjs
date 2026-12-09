#!/usr/bin/env node
/**
 * Upaya readiness check.
 *
 *   node scripts/upaya/doctor.mjs
 *
 * Reports what is configured, what the database is missing, and whether the Upaya API answers —
 * without creating, booking or charging anything. Every call it makes is a read.
 *
 * Run it before going live, and again whenever deliveries start behaving oddly: almost every failure
 * in this integration is one of the four things below being absent (a key, a migration, the area
 * cache, or the webhook URL) rather than a bug in the code.
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const BASE_URLS = {
  production: 'https://portal-api.upaya.com.np/api/v1/client',
  staging: 'https://staging-api.upaya.com.np/api/v1/client',
}

function loadEnv(file = '.env.local') {
  try {
    return Object.fromEntries(
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .filter((l) => /^\s*[A-Z_][A-Z0-9_]*=/.test(l))
        .map((l) => {
          const i = l.indexOf('=')
          return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
        }),
    )
  } catch {
    console.error(`Could not read ${file}`)
    process.exit(1)
  }
}

const env = loadEnv()
const pass = []
const warn = []
const fail = []

const ok = (m) => pass.push(m)
const no = (m) => fail.push(m)
const meh = (m) => warn.push(m)

/* ---------------------------------------------------------------- *
 * 1. Configuration
 * ---------------------------------------------------------------- */

const environment = env.UPAYA_ENVIRONMENT === 'production' ? 'production' : 'staging'
const baseUrl = (env.UPAYA_BASE_URL || '').trim() || BASE_URLS[environment]
const key = (env.UPAYA_API_KEY || '').trim()

console.log(`\nUpaya readiness — ${environment.toUpperCase()}`)
console.log(`${baseUrl}\n`)

if (!key) no('UPAYA_API_KEY is empty. Nothing can reach Upaya until it is set (Portal -> Profile -> API Key).')
else if (key.length !== 32) meh(`UPAYA_API_KEY is ${key.length} characters; the documented length is 32.`)
else ok('UPAYA_API_KEY is set (32 characters).')

const token = (env.UPAYA_WEBHOOK_TOKEN || '').trim()
if (token.length < 16) no('UPAYA_WEBHOOK_TOKEN is missing or under 16 characters. The webhook endpoint answers 404 until it is set.')
else ok(`UPAYA_WEBHOOK_TOKEN is set (${token.length} characters).`)

const internal = (env.INTERNAL_SECRET || '').trim()
if (internal.length < 16) no('INTERNAL_SECRET is missing. The reconcile cron cannot authenticate, so missed webhooks are never caught up.')
else ok('INTERNAL_SECRET is set.')

const mode = env.UPAYA_PICKUP_MODE === 'seller' ? 'seller' : 'account'
const prefix = (env.UPAYA_PICKUP_FIELD_PREFIX || '').trim()
const fieldMap = (env.UPAYA_PICKUP_FIELD_MAP || '').trim()
if (mode === 'seller' && !prefix && !fieldMap) {
  no('UPAYA_PICKUP_MODE=seller but no pickup field names are configured, so every booking will refuse. Run the pickup probe.')
} else if (mode === 'seller') {
  ok(`Pickup mode: seller (collecting from the seller's door, fields "${prefix || 'custom map'}").`)
} else {
  meh('Pickup mode: account — Upaya collects from YOUR address, not the seller\'s. Set UPAYA_PICKUP_MODE=seller once the probe confirms the field names.')
}

if (environment === 'production') {
  meh('Production: Upaya does not send webhook test events to production URLs, so the webhook handler cannot be exercised here. Verify it on staging.')
}

/* ---------------------------------------------------------------- *
 * 2. Database
 * ---------------------------------------------------------------- */

if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  no('Supabase credentials are missing from .env.local, so the database cannot be checked.')
} else {
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const probes = [
    ['upaya_areas', 'table', '016', () => db.from('upaya_areas').select('area_id', { count: 'exact', head: true })],
    ['upaya_webhook_events', 'table', '016', () => db.from('upaya_webhook_events').select('id', { count: 'exact', head: true })],
    ['deliveries.upaya_tracking_code', 'column', '016', () => db.from('deliveries').select('upaya_tracking_code').limit(1)],
    ['upaya_rate_cache', 'table', '017', () => db.from('upaya_rate_cache').select('location_id', { count: 'exact', head: true })],
    ['orders.delivery_rate_source', 'column', '017', () => db.from('orders').select('delivery_rate_source').limit(1)],
    ['product_pickups.upaya_area_id', 'column', '017', () => db.from('product_pickups').select('upaya_area_id').limit(1)],
  ]

  let areaCount = null
  for (const [name, kind, migration, run] of probes) {
    const { error, count } = await run()
    if (error) no(`${kind} ${name} is missing — run supabase/run-${migration}-*.sql`)
    else {
      ok(`${kind} ${name} exists.`)
      if (name === 'upaya_areas') areaCount = count ?? 0
    }
  }

  /**
   * Schema smoke test.
   *
   * PostgREST answers a select naming a column that does not exist with an error, not an exception,
   * so a typo surfaces as an empty result somewhere far away. That is exactly how `products(category)`
   * — the column is `category_id`, with a `categories` relation — reached production and made
   * checkout report "Your cart is empty" while the order summary showed two items.
   *
   * These are the real selects from the delivery path, run against the real database.
   */
  const selects = [
    ['cart quote', () => db.from('cart_items').select('quantity, products(id, price, location, status, categories(slug))').limit(1)],
    ['order items for booking', () => db.from('order_items').select('title, quantity, products(categories(slug))').limit(1)],
    ['order lines', () => db.from('order_items').select('id, quantity, products(id, title, condition, price, status, seller_id, location, quantity, categories(slug))').limit(1)],
    ['delivery + courier columns', () => db.from('deliveries').select('order_id, upaya_tracking_code, upaya_status, upaya_area_id, upaya_reference, upaya_booking_attempts').limit(1)],
    ['seller pickup', () => db.from('product_pickups').select('address, upaya_area_id, upaya_location_id').limit(1)],
  ]
  for (const [name, run] of selects) {
    const { error } = await run()
    if (error) no(`select "${name}" is invalid: ${error.code ?? ''} ${error.message}`)
    else ok(`select "${name}" matches the schema.`)
  }

  if (areaCount === 0) {
    no('upaya_areas is EMPTY. Both address pickers return nothing and every delivery quote falls back. Run the area sync.')
  } else if (areaCount !== null) {
    ok(`Area cache holds ${areaCount} areas.`)
    const { data: stale } = await db
      .from('upaya_areas')
      .select('synced_at')
      .order('synced_at', { ascending: false })
      .limit(1)
    const last = stale?.[0]?.synced_at
    if (last) {
      const hours = Math.round((Date.now() - new Date(last).getTime()) / 3_600_000)
      if (hours > 48) meh(`Area cache was last synced ${hours}h ago. The docs ask for a daily refresh.`)
      else ok(`Area cache synced ${hours}h ago.`)
    }
  }
}

/* ---------------------------------------------------------------- *
 * 3. Does Upaya answer?
 * ---------------------------------------------------------------- */

if (key) {
  try {
    const res = await fetch(`${baseUrl}/locations`, {
      headers: { 'X-API-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    })
    const text = await res.text()
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      /* not JSON */
    }

    if (res.ok) {
      const rows = Array.isArray(body?.data) ? body.data : []
      const areas = rows.reduce((n, l) => n + (l?.areas?.length ?? 0), 0)
      ok(`Upaya answered: ${rows.length} locations, ${areas} areas available to this account.`)
    } else {
      const detail = body?.errors?.[0]?.detail || body?.errors?.[0]?.title || text.slice(0, 200)
      no(`Upaya rejected the key: HTTP ${res.status} — ${detail}`)
      if (res.status === 401) {
        no('A 401 here usually means the key belongs to the OTHER environment. Keys are not shared between staging and production.')
      }
    }
  } catch (err) {
    no(`Could not reach ${baseUrl}: ${err?.message ?? 'unknown error'}`)
  }
}

/* ---------------------------------------------------------------- *
 * Report
 * ---------------------------------------------------------------- */

const show = (title, lines, mark) => {
  if (!lines.length) return
  console.log(`${title}`)
  for (const l of lines) console.log(`  ${mark} ${l}`)
  console.log('')
}

show('Ready', pass, '+')
show('Worth knowing', warn, '~')
show('Blocking', fail, 'x')

if (fail.length) {
  console.log(`${fail.length} blocking item${fail.length === 1 ? '' : 's'} — deliveries will not work end to end yet.\n`)
  process.exit(1)
}
console.log('No blocking items.\n')

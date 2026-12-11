#!/usr/bin/env node
/**
 * NCM go-live runner.
 *
 *   node scripts/ncm/setup.mjs branches       # list branches, and which we may send FROM
 *   node scripts/ncm/setup.mjs sync-branches  # cache them locally (required before anything works)
 *   node scripts/ncm/setup.mjs set-webhook    # register our webhook URL with NCM
 *   node scripts/ncm/setup.mjs test-webhook   # ask NCM to POST a test payload at it
 *   node scripts/ncm/setup.mjs rate <from> <to> [type]
 *   node scripts/ncm/setup.mjs status <orderId>
 *
 * Nothing here creates a parcel. Reads are reads; sync-branches writes only to our own cache; and
 * set-webhook only registers a URL.
 *
 * This exists because the admin endpoints need a signed-in session, which a terminal does not have.
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\s*[A-Z_][A-Z0-9_]*=/.test(l))
    .map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
    }),
)

const HOST = (env.NCM_HOST || 'https://demo.nepalcanmove.com').replace(/\/+$/, '')
const TOKEN = (env.NCM_TOKEN || '').trim()
const TYPE = env.NCM_DELIVERY_TYPE || 'Door2Door'
const RATE_TYPE = { Door2Door: 'Pickup/Collect', Branch2Door: 'Send', Door2Branch: 'D2B', Branch2Branch: 'B2B' }

const [cmd, ...rest] = process.argv.slice(2)

const HELP = `
Commands:
  branches              list NCM branches, and which ones we may send FROM
  sync-branches         cache them locally (required before the pickers work)
  set-webhook           register our webhook URL with NCM
  test-webhook          ask NCM to POST a test payload at our webhook
  rate <from> <to> [type]   delivery charge between two branches
  status <orderId>      status history for one NCM order

Readiness check:  node scripts/ncm/doctor.mjs
`

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(HELP)
  process.exit(0)
}

if (!TOKEN) {
  console.error('\nNCM_TOKEN is empty in .env.local - nothing can be run yet.')
  console.error('Get it from the NCM vendor portal, or ask their IT admin.\n')
  process.exit(1)
}

const db = () =>
  createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

async function call(path, { method = 'GET', body, query } = {}) {
  const url = new URL(HOST + path)
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v))
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Token ${TOKEN}`,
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

const fail = (r) => `HTTP ${r.status} ${r.body?.detail ?? r.body?.message ?? r.text.slice(0, 160).replace(/\s+/g, ' ')}`

/**
 * Mirrors parseGeocode in src/lib/ncm/geocode.ts. Keep the two in step: a branch plotted in the
 * wrong place is worse than one not plotted, so both refuse '0,0' and anything outside Nepal.
 */
const parseGeocode = (raw) => {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^[[(]|[\])]$/g, '').trim()
  if (!cleaned) return null
  const parts = cleaned.split(/\s*[,;]\s*/).filter((x) => x !== '')
  if (parts.length !== 2) return null
  const lat = Number(parts[0]), lon = Number(parts[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat === 0 && lon === 0) return null
  if (lat < 26.3 || lat > 30.5 || lon < 80 || lon > 88.3) return null
  return { latitude: lat, longitude: lon }
}

const readBranch = (raw) => {
  const name = String(raw?.name ?? raw?.branch ?? raw?.branch_name ?? '').trim()
  if (!name) return null
  // NCM's live API sends district_name / province_name / areas_covered. Those come first:
  // reading only the shorter guesses stored null for all 649 branches, which blanked the picker's
  // area search and left branches unable to say which launch city they are in.
  const covered = raw.areas_covered ?? raw.covered_areas ?? raw.coveredAreas ?? raw.areas ?? ''
  return {
    name: name.toUpperCase(),
    district: String(raw.district_name ?? raw.district ?? '').trim(),
    region: String(raw.province_name ?? raw.region ?? '').trim(),
    phone: String(raw.phone ?? '').trim(),
    covered: Array.isArray(covered) ? covered.join(', ') : String(covered ?? ''),
    coordinates: parseGeocode(raw.geocode),
  }
}

async function loadBranches() {
  const [all, mine] = await Promise.all([call('/api/v2/branches'), call('/api/v2/vendor/assigned-branches')])
  if (!all.ok) throw new Error(`branches: ${fail(all)}`)
  if (!mine.ok) throw new Error(`assigned-branches: ${fail(mine)}`)
  const list = Array.isArray(all.body) ? all.body : (all.body?.results ?? [])
  const assigned = new Set((Array.isArray(mine.body) ? mine.body : []).map((b) => String(b).trim().toUpperCase()))
  const rows = list.map(readBranch).filter(Boolean)
  for (const name of assigned) if (!rows.some((r) => r.name === name)) rows.push({ name, district: '', region: '', phone: '', covered: '', coordinates: null })
  return { rows, assigned }
}

async function branches() {
  console.log('\n-- branches --')
  const { rows, assigned } = await loadBranches()
  console.log(`${rows.length} branches, ${assigned.size} assigned to us\n`)
  console.log('Branches we may send FROM (valid NCM_DEFAULT_BRANCH values):')
  for (const name of assigned) console.log(`  ${name}`)
  console.log('\nFirst 15 destinations:')
  for (const b of rows.slice(0, 15)) console.log(`  ${b.name.padEnd(18)} ${b.district || ''}`)
  return true
}

async function syncBranches() {
  console.log('\n-- sync-branches --')
  const { rows, assigned } = await loadBranches()
  if (!rows.length) {
    console.error('FAILED: NCM returned no branches.')
    return false
  }
  const stamp = new Date().toISOString()
  const client = db()
  const payload = rows.map((b) => ({
    name: b.name,
    district: b.district || null,
    region: b.region || null,
    phone: b.phone || null,
    covered_areas: b.covered || null,
    latitude: b.coordinates?.latitude ?? null,
    longitude: b.coordinates?.longitude ?? null,
    is_assigned: assigned.has(b.name),
    synced_at: stamp,
  }))
  for (let i = 0; i < payload.length; i += 500) {
    const { error } = await client.from('ncm_branches').upsert(payload.slice(i, i + 500), { onConflict: 'name' })
    if (error) {
      console.error(`FAILED writing branches: ${error.message}`)
      return false
    }
  }
  const { data: removed } = await client.from('ncm_branches').delete().lt('synced_at', stamp).select('name')
  console.log(`Stored ${payload.length} branches (${assigned.size} assigned); removed ${removed?.length ?? 0} withdrawn.`)
  return true
}

function webhookUrl() {
  const token = (env.NCM_WEBHOOK_TOKEN || '').trim()
  const site = (env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')
  if (token.length < 16) throw new Error('NCM_WEBHOOK_TOKEN is missing or under 16 characters.')
  if (!/^https?:\/\//i.test(site)) throw new Error(`NEXT_PUBLIC_APP_URL is "${site || '(unset)'}". NCM needs a reachable URL.`)
  return `${site}/api/delivery/ncm/webhook/${token}`
}

async function setWebhook() {
  console.log('\n-- set-webhook --')
  const url = webhookUrl()
  const r = await call('/api/v2/vendor/webhook', { method: 'POST', body: { webhook_url: url } })
  if (!r.ok) {
    console.error(`FAILED: ${fail(r)}`)
    return false
  }
  console.log(`Registered: ${url.replace(/\/[^/]+$/, '/<token>')}`)
  console.log(r.body?.message ?? 'NCM accepted the webhook URL.')
  console.log('\nThe Order Comment Webhook URL can only be set in the vendor portal.')
  console.log('Point it at the SAME URL — the handler routes on the event name.')
  return true
}

async function testWebhook() {
  console.log('\n-- test-webhook --')
  const url = webhookUrl()
  const r = await call('/api/v2/vendor/webhook/test', { method: 'POST', body: { webhook_url: url } })
  if (!r.ok) {
    console.error(`FAILED to ask NCM: ${fail(r)}`)
    return false
  }
  // The call returns 200 even when OUR endpoint fails; the outcome is in the body.
  const b = r.body ?? {}
  if (b.success && b.status_code >= 200 && b.status_code < 300) {
    console.log(`Our endpoint answered HTTP ${b.status_code}. The webhook works.`)
    return true
  }
  console.error(`Our endpoint did not answer properly: ${JSON.stringify(b).slice(0, 300)}`)
  console.error('A 404 usually means NCM_WEBHOOK_TOKEN differs between here and the deployed app.')
  return false
}

async function rate(from, to, type) {
  console.log('\n-- rate --')
  if (!from || !to) {
    console.error('Usage: node scripts/ncm/setup.mjs rate <fromBranch> <toBranch> [Door2Door|Branch2Door|Door2Branch|Branch2Branch]')
    return false
  }
  const t = RATE_TYPE[type || TYPE] ?? 'Pickup/Collect'
  const r = await call('/api/v1/shipping-rate', { query: { creation: from.toUpperCase(), destination: to.toUpperCase(), type: t } })
  if (!r.ok) {
    console.error(`FAILED: ${fail(r)}`)
    return false
  }
  console.log(`${from.toUpperCase()} -> ${to.toUpperCase()} (${t})`)
  console.log(JSON.stringify(r.body, null, 2).slice(0, 600))
  console.log('\nThis is what a buyer is charged, passed through exactly.')
  return true
}

async function status(orderId) {
  console.log('\n-- status --')
  if (!orderId) {
    console.error('Usage: node scripts/ncm/setup.mjs status <orderId>')
    return false
  }
  const [detail, history] = await Promise.all([
    call('/api/v1/order', { query: { id: orderId } }),
    call('/api/v1/order/status', { query: { id: orderId } }),
  ])
  if (!detail.ok) {
    console.error(`FAILED: ${fail(detail)}`)
    return false
  }
  console.log(JSON.stringify(detail.body, null, 2))
  if (history.ok && Array.isArray(history.body)) {
    console.log('\nHistory:')
    for (const row of history.body) console.log(`  ${row.added_time ?? ''}  ${row.status ?? ''}`)
  }
  return true
}

console.log(`\nNCM  ${HOST}`)
// Parse the hostname: /(^|\.)demo\./ never matches "https://demo.…", because there the "demo." is
// preceded by a slash — and announcing a sandbox as production is the wrong way round to be wrong.
if (/^demo\./i.test(new URL(HOST).hostname)) console.log('This is the DEMO host. Nothing here affects real parcels.')
else console.log('This is a PRODUCTION host. No command here creates a parcel.')

let fine = true
try {
  switch (cmd) {
    case 'branches': fine = await branches(); break
    case 'sync-branches': fine = await syncBranches(); break
    case 'set-webhook': fine = await setWebhook(); break
    case 'test-webhook': fine = await testWebhook(); break
    case 'rate': fine = await rate(rest[0], rest[1], rest[2]); break
    case 'status': fine = await status(rest[0]); break
    default:
      console.error(`Unknown command "${cmd}".`)
      console.log(HELP)
      process.exit(1)
  }
} catch (err) {
  console.error(`\n${err?.message ?? err}`)
  fine = false
}

console.log('')
process.exit(fine ? 0 : 1)

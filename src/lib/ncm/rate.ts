/**
 * The delivery charge, from NCM.
 *
 * The buyer pays exactly what NCM quotes — no markup — so this decides real money on every order.
 *
 * NCM prices branch to branch rather than by weight and distance, which makes the quote far more
 * cacheable than a per-parcel courier's: the same two branches and delivery type always cost the
 * same, whatever is in the box. One cached row serves every order on that route.
 *
 * A failure must never block a sale. When NCM cannot be reached the old distance formula prices the
 * order and it is stamped `delivery_rate_source = 'fallback'`, because such an order may have been
 * quoted below what NCM later bills us.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { deliveryFeeForKm } from '@/lib/pricing'
import { TelegramService } from '@/lib/telegram/service'
import { isNcmConfigured, ncmDeliveryType } from './client'
import { getRate } from './service'
import type { NcmDeliveryType } from './types'

/** NCM rates change rarely, and a route's price does not vary by parcel. A day is comfortable. */
const CACHE_HOURS = 24

export interface DeliveryRate {
  fee: number
  source: 'ncm' | 'fallback'
  quoted?: number
  fromBranch?: string
  toBranch?: string
  reason?: string
}

const toRupees = (n: number) => Math.ceil(Number(n) * 100) / 100

export async function deliveryFeeFor(
  admin: SupabaseClient,
  input: { fromBranch: string; toBranch: string; fallbackKm: number; deliveryType?: NcmDeliveryType },
): Promise<DeliveryRate> {
  const fallback = (reason: string): DeliveryRate => ({
    fee: deliveryFeeForKm(input.fallbackKm),
    source: 'fallback',
    reason,
  })

  if (!isNcmConfigured()) return fallback('NCM is not configured')
  if (!input.fromBranch || !input.toBranch) return fallback('The order has no origin or destination branch')

  const type = (input.deliveryType ?? ncmDeliveryType()) as NcmDeliveryType
  const from = input.fromBranch.toUpperCase()
  const to = input.toBranch.toUpperCase()

  const { data: hit } = await admin
    .from('ncm_rate_cache')
    .select('charge, fetched_at')
    .eq('from_branch', from)
    .eq('to_branch', to)
    .eq('delivery_type', type)
    .maybeSingle()

  const fresh = hit?.fetched_at && Date.now() - new Date(hit.fetched_at).getTime() < CACHE_HOURS * 3_600_000
  if (fresh && hit) {
    return { fee: toRupees(hit.charge), source: 'ncm', quoted: Number(hit.charge), fromBranch: from, toBranch: to }
  }

  try {
    const { charge } = await getRate({ fromBranch: from, toBranch: to, deliveryType: type })
    // A zero or missing charge is not a free delivery, it is an answer we do not understand.
    if (!Number.isFinite(charge) || !charge || charge <= 0) {
      return fallback(`NCM returned no usable charge for ${from} to ${to}`)
    }

    await admin.from('ncm_rate_cache').upsert(
      { from_branch: from, to_branch: to, delivery_type: type, charge, fetched_at: new Date().toISOString() },
      { onConflict: 'from_branch,to_branch,delivery_type' },
    )

    return { fee: toRupees(charge), source: 'ncm', quoted: charge, fromBranch: from, toBranch: to }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown'

    // A stale quote beats our own formula: it is still NCM's real price, just older.
    if (hit) {
      console.warn(`[NCM] rate call failed, using a stale cached quote: ${message}`)
      return {
        fee: toRupees(hit.charge),
        source: 'ncm',
        quoted: Number(hit.charge),
        fromBranch: from,
        toBranch: to,
        reason: 'stale cached quote (NCM unreachable)',
      }
    }

    TelegramService.sendAdminNotification(
      `NCM: rate unavailable\nRoute: ${from} -> ${to} (${type})\n${message}\nThis order was priced by our own distance formula instead — check the margin on it.`,
    ).catch(() => {})
    return fallback(`NCM rate unavailable: ${message}`)
  }
}

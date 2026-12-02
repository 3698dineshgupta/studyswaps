/**
 * The Upaya status model. These are the rules the Upaya docs state as requirements for any receiver,
 * so they are tested as rules rather than as implementation details.
 */
import {
  classifyUpayaStatus,
  isUpayaDelivered,
  normalizeUpayaStatus,
  shouldApplyOrderStatus,
} from '@/lib/upaya/status'
import { UPAYA_FINAL_STATUSES, UPAYA_STATUSES } from '@/lib/upaya/types'

describe('normalizeUpayaStatus', () => {
  it('accepts the hyphenated form webhooks send', () => {
    expect(normalizeUpayaStatus('picked-up-by-rider')).toBe('picked-up-by-rider')
  })

  it('accepts the title-case form /track-order sends', () => {
    // The docs: "lowercase it and replace spaces with -" to compare with webhook values.
    expect(normalizeUpayaStatus('Picked Up By Rider')).toBe('picked-up-by-rider')
    expect(normalizeUpayaStatus('Dispatched With Rider')).toBe('dispatched-with-rider')
    expect(normalizeUpayaStatus('Unassigned Pickup')).toBe('unassigned-pickup')
  })

  it('survives junk without throwing', () => {
    expect(normalizeUpayaStatus(null)).toBe('')
    expect(normalizeUpayaStatus(undefined)).toBe('')
    expect(normalizeUpayaStatus('  DELIVERED  ')).toBe('delivered')
    expect(normalizeUpayaStatus('in__transit  to   hub')).toBe('in-transit-to-hub')
  })
})

describe('classifyUpayaStatus', () => {
  it('knows every documented status', () => {
    for (const status of UPAYA_STATUSES) {
      const info = classifyUpayaStatus(status)
      expect(info.known).toBe(true)
      expect(info.description).toBeTruthy()
      expect(info.rank).toBeGreaterThan(0)
    }
  })

  it('marks exactly the documented final statuses as final', () => {
    const final = UPAYA_STATUSES.filter((s) => classifyUpayaStatus(s).final)
    expect(final.sort()).toEqual([...UPAYA_FINAL_STATUSES].sort())
  })

  it('treats an unknown status as harmless progress, never a failure', () => {
    // "New statuses can be added. If you receive one you don't know, treat the order as in progress."
    const info = classifyUpayaStatus('quantum-teleported')
    expect(info.known).toBe(false)
    expect(info.final).toBe(false)
    // The important part: an unknown status can never deliver, cancel or return an order by accident.
    expect(info.orderStatus).toBeNull()
    expect(info.description).toContain('quantum teleported')
  })

  it('maps the happy path to our own stages', () => {
    expect(classifyUpayaStatus('unassigned-pickup').orderStatus).toBe('PICKED_UP')
    expect(classifyUpayaStatus('picked-up-by-rider').orderStatus).toBe('IN_TRANSIT')
    expect(classifyUpayaStatus('received-at-hub').orderStatus).toBe('IN_TRANSIT')
    expect(classifyUpayaStatus('dispatched-with-rider').orderStatus).toBe('OUT_FOR_DELIVERY')
    expect(classifyUpayaStatus('delivered').orderStatus).toBe('DELIVERED')
    expect(classifyUpayaStatus('returned-to-vendor').orderStatus).toBe('RETURNED')
    expect(classifyUpayaStatus('cancelled').orderStatus).toBe('CANCELLED')
    expect(classifyUpayaStatus('loss-and-damage').orderStatus).toBe('DISPUTED')
  })

  it('does not treat a retryable failure as the end of the road', () => {
    // Up to 3 delivery attempts are made, so one failure must not move the order anywhere.
    expect(classifyUpayaStatus('on-field-failed-delivery').orderStatus).toBeNull()
    expect(classifyUpayaStatus('failed-pickup').orderStatus).toBeNull()
    expect(classifyUpayaStatus('hold').orderStatus).toBeNull()
    expect(classifyUpayaStatus('redirected').orderStatus).toBeNull()
  })
})

describe('shouldApplyOrderStatus', () => {
  it('moves an order forward', () => {
    expect(shouldApplyOrderStatus('PICKED_UP', 'IN_TRANSIT').apply).toBe(true)
    expect(shouldApplyOrderStatus('IN_TRANSIT', 'OUT_FOR_DELIVERY').apply).toBe(true)
    expect(shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'DELIVERED').apply).toBe(true)
  })

  it('refuses to rewind when events arrive out of order', () => {
    // "Order of events is not guaranteed. Two updates can arrive out of order."
    const back = shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'IN_TRANSIT')
    expect(back.apply).toBe(false)
    expect(back).toMatchObject({ reason: 'backwards' })
  })

  it('makes a repeat of the same status a no-op', () => {
    // "Handling the same tracking_code + status twice must be harmless."
    expect(shouldApplyOrderStatus('DELIVERED', 'DELIVERED')).toMatchObject({ apply: false, reason: 'same' })
  })

  it('never reopens an order whose money is already settled or reversed', () => {
    for (const locked of ['BUYER_CONFIRMED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'RETURNED', 'DISPUTED']) {
      expect(shouldApplyOrderStatus(locked, 'DELIVERED')).toMatchObject({ apply: false, reason: 'locked' })
      expect(shouldApplyOrderStatus(locked, 'IN_TRANSIT')).toMatchObject({ apply: false, reason: 'locked' })
    }
  })

  it('lets a late "delivered" through for an order still in transit', () => {
    expect(shouldApplyOrderStatus('IN_TRANSIT', 'DELIVERED').apply).toBe(true)
  })

  it('applies an escalation even though it is not forward progress', () => {
    // A return or a lost parcel must reach ops whatever stage the order was sitting at.
    expect(shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'RETURN_APPROVED').apply).toBe(true)
    expect(shouldApplyOrderStatus('IN_TRANSIT', 'DISPUTED').apply).toBe(true)
    expect(shouldApplyOrderStatus('PICKED_UP', 'CANCELLED').apply).toBe(true)
  })

  it('does nothing when the status maps to no order change', () => {
    expect(shouldApplyOrderStatus('IN_TRANSIT', null)).toMatchObject({ apply: false, reason: 'no_mapping' })
  })

  it('leaves an order that is already off the happy path to a human', () => {
    expect(shouldApplyOrderStatus('RETURN_REQUESTED', 'OUT_FOR_DELIVERY').apply).toBe(false)
  })
})

describe('isUpayaDelivered', () => {
  it('recognises delivery in both forms Upaya sends', () => {
    expect(isUpayaDelivered('delivered')).toBe(true)
    expect(isUpayaDelivered('Delivered')).toBe(true)
  })

  it('is not fooled by anything else', () => {
    expect(isUpayaDelivered('out-for-return')).toBe(false)
    expect(isUpayaDelivered('on-field-failed-delivery')).toBe(false)
    expect(isUpayaDelivered('')).toBe(false)
    expect(isUpayaDelivered(null)).toBe(false)
  })
})

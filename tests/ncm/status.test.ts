/**
 * The NCM status model.
 *
 * NCM describes the same journey two ways that do not line up: webhooks carry an `event`
 * ("sent_for_delivery") plus a `status` label their docs warn "can differ from the order's status in
 * NCM", while the polling endpoints return only a label ("Sent for Delivery"). Both have to land on
 * the same internal meaning, which is what these tests pin.
 */
import { classifyNcm, isNcmDelivered, normalizeLabel, shouldApplyOrderStatus } from '@/lib/ncm/status'
import { NCM_EVENTS, NCM_STATUS_LABELS, webhookOrderIds } from '@/lib/ncm/types'

describe('classifyNcm — events and labels agree', () => {
  it('reads every documented event', () => {
    for (const event of NCM_EVENTS) {
      // comment_added is handled by the comment path, not the status path.
      if (event === 'comment_added') continue
      const info = classifyNcm({ event })
      expect(info.known).toBe(true)
      expect(info.description).toBeTruthy()
    }
  })

  it('reads every documented status label', () => {
    for (const status of NCM_STATUS_LABELS) {
      expect(classifyNcm({ status }).known).toBe(true)
    }
  })

  it('maps an event and its label to the same order status', () => {
    const pairs: [string, string][] = [
      ['pickup_completed', 'Pickup Complete'],
      ['order_dispatched', 'Dispatched'],
      ['order_arrived', 'Arrived'],
      ['sent_for_delivery', 'Sent for Delivery'],
      ['delivery_completed', 'Delivered'],
      ['order_marked_rtv', 'Order Marked Return'],
      ['rtv_delivery', 'RTV Delivered'],
    ]
    for (const [event, status] of pairs) {
      expect(classifyNcm({ event }).orderStatus).toBe(classifyNcm({ status }).orderStatus)
    }
  })

  it('prefers the event when the two disagree, as the docs instruct', () => {
    // After send_to_vendor the order shows "Sent to Vendor"; after rtv_delivery it shows "Delivered".
    // Trusting the label there would mark a parcel returning to US as delivered to the BUYER.
    const info = classifyNcm({ event: 'rtv_delivery', status: 'Delivered' })
    expect(info.orderStatus).toBe('RETURNED')
    expect(info.orderStatus).not.toBe('DELIVERED')
  })

  it('accepts both spellings NCM uses for the return trip', () => {
    expect(classifyNcm({ status: 'Sent to Vendor' }).orderStatus).toBe('RETURN_APPROVED')
    expect(classifyNcm({ status: 'Send to Vendor' }).orderStatus).toBe('RETURN_APPROVED')
  })

  it('treats an unknown event as harmless, never a failure', () => {
    // "New events may be added in the future. Return a 2xx status for events you don't recognise."
    const info = classifyNcm({ event: 'teleported_to_orbit' })
    expect(info.known).toBe(false)
    expect(info.final).toBe(false)
    // The important part: an unknown event can never deliver, return or dispute an order.
    expect(info.orderStatus).toBeNull()
  })

  it('does not move the order when a parcel merely re-enters the warehouse', () => {
    // The docs say this can follow dispatch, delivery OR a return trip, so it says where the parcel
    // is, not where the order is going.
    expect(classifyNcm({ event: 'returned_to_warehouse' }).orderStatus).toBeNull()
  })

  it('escalates a refund or exchange rather than guessing', () => {
    // Both create NEW orders at NCM whose ids are not ours until someone records them.
    expect(classifyNcm({ event: 'refund_initiated' }).orderStatus).toBe('DISPUTED')
    expect(classifyNcm({ event: 'exchange_initiated' }).orderStatus).toBe('DISPUTED')
  })

  it('survives junk', () => {
    expect(classifyNcm({}).known).toBe(false)
    expect(classifyNcm({ event: null, status: undefined }).orderStatus).toBeNull()
    expect(normalizeLabel('  Sent   For_Delivery ')).toBe('sent for delivery')
  })
})

describe('shouldApplyOrderStatus', () => {
  it('moves an order forward', () => {
    expect(shouldApplyOrderStatus('PICKED_UP', 'IN_TRANSIT').apply).toBe(true)
    expect(shouldApplyOrderStatus('IN_TRANSIT', 'OUT_FOR_DELIVERY').apply).toBe(true)
    expect(shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'DELIVERED').apply).toBe(true)
  })

  it('makes a repeated bulk event a no-op', () => {
    // NCM bulk events repeat freely: this is the common case, not an edge.
    expect(shouldApplyOrderStatus('DELIVERED', 'DELIVERED')).toMatchObject({ apply: false, reason: 'same' })
  })

  it('refuses to rewind when an update arrives late', () => {
    expect(shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'IN_TRANSIT')).toMatchObject({ apply: false, reason: 'backwards' })
  })

  it('never reopens an order whose money is settled or reversed', () => {
    for (const locked of ['BUYER_CONFIRMED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'RETURNED', 'DISPUTED']) {
      expect(shouldApplyOrderStatus(locked, 'DELIVERED')).toMatchObject({ apply: false, reason: 'locked' })
    }
  })

  it('applies an escalation even though it is not forward progress', () => {
    expect(shouldApplyOrderStatus('OUT_FOR_DELIVERY', 'RETURN_APPROVED').apply).toBe(true)
    expect(shouldApplyOrderStatus('IN_TRANSIT', 'DISPUTED').apply).toBe(true)
  })
})

describe('isNcmDelivered — the only trigger for releasing money', () => {
  it('is true for delivery to the buyer', () => {
    expect(isNcmDelivered({ event: 'delivery_completed' })).toBe(true)
    expect(isNcmDelivered({ status: 'Delivered' })).toBe(true)
  })

  it('is FALSE for a return delivered back to us, despite its "Delivered" label', () => {
    // The trap: rtv_delivery means the parcel came back. Paying the seller here would be paying for
    // a sale that did not happen.
    expect(isNcmDelivered({ event: 'rtv_delivery', status: 'Delivered' })).toBe(false)
    expect(isNcmDelivered({ status: 'RTV Delivered' })).toBe(false)
  })

  it('is false for everything else', () => {
    expect(isNcmDelivered({ event: 'sent_for_delivery' })).toBe(false)
    expect(isNcmDelivered({ event: 'returned_to_warehouse' })).toBe(false)
    expect(isNcmDelivered({})).toBe(false)
  })
})

describe('webhookOrderIds — one event can name many orders', () => {
  it('reads the single-order shape', () => {
    expect(webhookOrderIds({ order_id: '123456', event: 'delivery_completed' })).toEqual(['123456'])
  })

  it('reads the bulk shape', () => {
    expect(webhookOrderIds({ order_ids: ['1', '2', '3'], event: 'order_dispatched' })).toEqual(['1', '2', '3'])
  })

  it('reads both, because the docs say the field depends on the event', () => {
    expect(webhookOrderIds({ order_id: '1', order_ids: ['2'] })).toEqual(['1', '2'])
  })

  it('de-duplicates and coerces to strings', () => {
    expect(webhookOrderIds({ order_id: 7, order_ids: [7, '7', 8] })).toEqual(['7', '8'])
  })

  it('returns nothing for a payload with no ids', () => {
    expect(webhookOrderIds({ event: 'order_dispatched' })).toEqual([])
    expect(webhookOrderIds(null)).toEqual([])
  })
})

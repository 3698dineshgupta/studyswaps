/**
 * Seller-paid delivery.
 *
 * This is real money moving between three parties, decided at listing time but settled at checkout
 * when the courier's actual charge is finally known. The rules worth pinning:
 *
 *   - the buyer pays the listed price plus the platform fee, and nothing for delivery
 *   - the seller's payout drops by exactly the courier's charge
 *   - a seller can never end up owing money, however the charge lands
 *   - the platform fee is unaffected either way
 */
import { canOfferFreeDelivery, commissionFor, priceOrder, PLATFORM_FEE, DELIVERY } from '@/lib/pricing'

describe('priceOrder — buyer pays delivery (the default)', () => {
  const p = priceOrder(2000, 5, 180)

  it('adds delivery to what the buyer pays', () => {
    expect(p.buyerDeliveryFee).toBe(180)
    expect(p.total).toBe(2000 + 180 + PLATFORM_FEE)
  })

  it('leaves the seller payout untouched by delivery', () => {
    expect(p.sellerDeliveryCost).toBe(0)
    expect(p.sellerNet).toBe(2000 - commissionFor(2000))
  })

  it('defaults to BUYER when nothing is passed', () => {
    expect(priceOrder(2000, 5, 180).deliveryPaidBy).toBe('BUYER')
  })
})

describe('priceOrder — seller pays delivery', () => {
  const p = priceOrder(2000, 5, 180, 'SELLER')

  it('charges the buyer nothing for delivery', () => {
    expect(p.buyerDeliveryFee).toBe(0)
    expect(p.total).toBe(2000 + PLATFORM_FEE)
  })

  it('still records what the courier charges, so the cost is never invisible', () => {
    // The fee has not gone away; it has moved. Ops must be able to see it on the order.
    expect(p.deliveryFee).toBe(180)
    expect(p.sellerDeliveryCost).toBe(180)
  })

  it('takes it out of the seller payout', () => {
    expect(p.sellerNet).toBe(2000 - commissionFor(2000) - 180)
  })

  it('does not touch the platform fee', () => {
    expect(p.platformFee).toBe(PLATFORM_FEE)
    expect(priceOrder(2000, 5, 180, 'BUYER').platformFee).toBe(PLATFORM_FEE)
  })

  it('costs the buyer less than the same item with buyer-paid delivery', () => {
    expect(p.total).toBeLessThan(priceOrder(2000, 5, 180, 'BUYER').total)
  })
})

describe('a seller can never owe money', () => {
  it('caps the seller contribution at their own earnings', () => {
    // Rs 200 item, Rs 400 courier charge: the listing form would not have offered this, but a
    // heavy parcel or a distant area can still push the real fee past the sale.
    const p = priceOrder(200, 40, 400, 'SELLER')
    expect(p.sellerNet).toBe(0)
    expect(p.sellerNet).toBeGreaterThanOrEqual(0)
    // Capped at what they had, not at the full charge — the platform absorbs the difference.
    expect(p.sellerDeliveryCost).toBe(200 - commissionFor(200))
  })

  it('never returns a negative payout for any combination', () => {
    for (const price of [1, 50, 200, 500, 2000, 50_000]) {
      for (const fee of [0, 100, 180, 400, 5000]) {
        expect(priceOrder(price, 10, fee, 'SELLER').sellerNet).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('still charges the buyer the right total when the seller is capped', () => {
    // The buyer's side is unaffected by the seller running out of margin.
    expect(priceOrder(200, 40, 400, 'SELLER').total).toBe(200 + PLATFORM_FEE)
  })
})

describe('canOfferFreeDelivery', () => {
  it('allows it when the sale comfortably covers a typical delivery', () => {
    expect(canOfferFreeDelivery(2000)).toBe(true)
  })

  it('refuses it when the item is too cheap to absorb one', () => {
    // Rs 200 would leave the seller Rs 190 against a ~Rs 150 delivery: a donation, not a discount.
    expect(canOfferFreeDelivery(200)).toBe(false)
    expect(canOfferFreeDelivery(50)).toBe(false)
  })

  it('measures against the real typical fee for the seller\'s city', () => {
    // A seller in an expensive area needs a higher price before the offer makes sense.
    expect(canOfferFreeDelivery(500, 100)).toBe(true)
    expect(canOfferFreeDelivery(500, 400)).toBe(false)
  })

  it('uses the standard delivery fee when none is given', () => {
    expect(canOfferFreeDelivery(DELIVERY.baseFee * 2.2)).toBe(true)
  })
})

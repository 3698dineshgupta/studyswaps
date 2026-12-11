/**
 * What a buyer is told about where their parcel is.
 *
 * The rules under test are the ones that keep tracking trustworthy rather than merely pretty:
 * a stage is never claimed without an event behind it, progress never runs backwards when the
 * courier and our own status disagree, a refunded order does not pretend to still be coming, and a
 * route is drawn only when BOTH ends have real coordinates — 338 of NCM's 649 branches have no
 * geocode, so half-known routes are the common case, not the edge case.
 */
import { buildJourney, buildRoute, routeProgress, stageOf, isHalted } from '@/lib/tracking/journey'
import { parseGeocode, isInNepal, distanceKm } from '@/lib/ncm/geocode'

const AT = {
  confirmed: '2026-12-10T08:00:00.000Z',
  packing: '2026-12-10T10:30:00.000Z',
  picked: '2026-12-10T14:00:00.000Z',
  transit: '2026-12-11T06:00:00.000Z',
}

describe('stageOf', () => {
  it('collapses our many statuses onto the six a buyer reads', () => {
    expect(stageOf('PAYMENT_CONFIRMED')).toBe(0)
    expect(stageOf('SELLER_ACCEPTED')).toBe(1)
    expect(stageOf('READY_FOR_PICKUP')).toBe(1)
    expect(stageOf('PICKED_UP')).toBe(2)
    expect(stageOf('IN_TRANSIT')).toBe(3)
    expect(stageOf('OUT_FOR_DELIVERY')).toBe(4)
    expect(stageOf('DELIVERED')).toBe(5)
    expect(stageOf('COMPLETED')).toBe(5)
  })

  it('treats a halted order as no progress at all', () => {
    for (const s of ['CANCELLED', 'REFUNDED', 'RETURNED', 'DISPUTED']) {
      expect(stageOf(s)).toBe(-1)
      expect(isHalted(s)).toBe(true)
    }
    expect(isHalted('IN_TRANSIT')).toBe(false)
  })
})

describe('buildJourney', () => {
  it('marks passed stages done, the reached one current, and the rest upcoming', () => {
    const j = buildJourney({
      status: 'IN_TRANSIT',
      events: [
        { status: 'PAYMENT_CONFIRMED', created_at: AT.confirmed },
        { status: 'PICKED_UP', created_at: AT.picked },
        { status: 'IN_TRANSIT', created_at: AT.transit },
      ],
    })
    expect(j.stages.map((s) => s.state)).toEqual(['done', 'done', 'done', 'current', 'upcoming', 'upcoming'])
    expect(j.currentIndex).toBe(3)
    expect(j.headline).toBe('On the way')
  })

  it('never shows a timestamp for a stage nothing told us about', () => {
    const j = buildJourney({ status: 'IN_TRANSIT', events: [{ status: 'IN_TRANSIT', created_at: AT.transit }] })
    // Passed, so done — but we hold no pickup event, so it carries no time rather than a guess.
    expect(j.stages[2].state).toBe('done')
    expect(j.stages[2].at).toBeNull()
    expect(j.stages[3].at).toBe(AT.transit)
    expect(j.stages[5].at).toBeNull()
  })

  it('does not go backwards when the courier runs ahead of our order status', () => {
    // A webhook can land before our own status catches up. Taking the furthest point means the
    // buyer never watches their parcel appear to reverse.
    const j = buildJourney({
      status: 'PACKING',
      events: [{ status: 'OUT_FOR_DELIVERY', created_at: AT.transit }],
    })
    expect(j.currentIndex).toBe(4)
    expect(j.headline).toBe('Out for delivery')
  })

  it('uses the earliest event for a stage, so a repeated webhook cannot move the time later', () => {
    const j = buildJourney({
      status: 'PICKED_UP',
      events: [
        { status: 'PICKED_UP', created_at: '2026-12-10T18:00:00.000Z' },
        { status: 'PICKED_UP', created_at: AT.picked },
      ],
    })
    expect(j.stages[2].at).toBe(AT.picked)
  })

  it('refuses to show progress on a refunded order', () => {
    const j = buildJourney({ status: 'REFUNDED', events: [{ status: 'PICKED_UP', created_at: AT.picked }] })
    expect(j.halted).toBe(true)
    expect(j.percent).toBe(0)
    expect(j.currentIndex).toBe(-1)
    expect(j.headline).toBe('This order is not on its way')
    expect(j.stages.every((s) => s.state === 'upcoming')).toBe(true)
  })

  it('reports the newest update, whatever order the events arrived in', () => {
    const j = buildJourney({
      status: 'IN_TRANSIT',
      events: [
        { status: 'IN_TRANSIT', created_at: AT.transit },
        { status: 'PAYMENT_CONFIRMED', created_at: AT.confirmed },
      ],
    })
    expect(j.lastUpdate?.created_at).toBe(AT.transit)
  })

  it('survives an order with no events at all', () => {
    const j = buildJourney({ status: 'PAYMENT_CONFIRMED' })
    expect(j.currentIndex).toBe(0)
    expect(j.percent).toBe(0)
    expect(j.stages[0].state).toBe('current')
  })

  it('reaches 100% only when delivered', () => {
    expect(buildJourney({ status: 'OUT_FOR_DELIVERY' }).percent).toBeLessThan(100)
    expect(buildJourney({ status: 'DELIVERED' }).percent).toBe(100)
    expect(buildJourney({ status: 'BUYER_CONFIRMED' }).percent).toBe(100)
  })

  it('names the branch for the stages that happen at one', () => {
    const j = buildJourney({ status: 'OUT_FOR_DELIVERY', fromBranch: 'BUTWAL', toBranch: 'TINKUNE' })
    expect(j.stages[2].where).toBe('BUTWAL')
    expect(j.stages[4].where).toBe('TINKUNE')
    expect(j.stages[0].where).toBeNull()
  })
})

describe('buildRoute — a line is drawn only when both ends are real', () => {
  const butwal = { name: 'BUTWAL', latitude: 27.668509, longitude: 83.458637 }
  const tinkune = { name: 'TINKUNE', latitude: 27.6866, longitude: 85.3454 }

  it('draws the route when both branches are located', () => {
    const r = buildRoute(butwal, tinkune)!
    expect(r.origin.name).toBe('BUTWAL')
    expect(r.destination.role).toBe('destination')
  })

  it('draws nothing when either end has no coordinates', () => {
    // JOGIKUTI is a real NCM branch with geocode null. This is the common case, not an error.
    expect(buildRoute(butwal, { name: 'JOGIKUTI', latitude: null, longitude: null })).toBeNull()
    expect(buildRoute({ name: 'JOGIKUTI', latitude: null, longitude: null }, tinkune)).toBeNull()
    expect(buildRoute(null, tinkune)).toBeNull()
    expect(buildRoute(butwal, undefined)).toBeNull()
  })

  it('draws nothing for a branch with a name but no name', () => {
    expect(buildRoute({ name: '', latitude: 27.7, longitude: 85.3 }, tinkune)).toBeNull()
  })
})

describe('routeProgress — a progress indicator, never a claimed position', () => {
  it('keeps the marker off both ends while the parcel is moving', () => {
    const transit = routeProgress(buildJourney({ status: 'IN_TRANSIT' }))
    expect(transit).toBeGreaterThan(0)
    expect(transit).toBeLessThan(1)
    expect(routeProgress(buildJourney({ status: 'PICKED_UP' }))).toBeGreaterThan(0)
    expect(routeProgress(buildJourney({ status: 'OUT_FOR_DELIVERY' }))).toBeLessThan(1)
  })

  it('sits at the origin before collection and at the destination once delivered', () => {
    expect(routeProgress(buildJourney({ status: 'PAYMENT_CONFIRMED' }))).toBe(0)
    expect(routeProgress(buildJourney({ status: 'PACKING' }))).toBe(0)
    expect(routeProgress(buildJourney({ status: 'DELIVERED' }))).toBe(1)
  })

  it('does not move at all on a halted order', () => {
    expect(routeProgress(buildJourney({ status: 'CANCELLED' }))).toBe(0)
  })
})

describe('parseGeocode — NCM sends one string, and sometimes nonsense', () => {
  it('reads the documented pair', () => {
    expect(parseGeocode('27.668509, 83.458637')).toEqual({ latitude: 27.668509, longitude: 83.458637 })
    expect(parseGeocode('  27.556126,83.785390 ')).toEqual({ latitude: 27.556126, longitude: 83.78539 })
  })

  it('refuses the ways it arrives broken', () => {
    // 338 of 649 live branches send null here, so this path is the common one.
    expect(parseGeocode(null)).toBeNull()
    expect(parseGeocode('')).toBeNull()
    expect(parseGeocode('27.66')).toBeNull()
    expect(parseGeocode('27.66, 83.45, 12')).toBeNull()
    expect(parseGeocode('abc, def')).toBeNull()
  })

  it('refuses "0, 0", which is NCM for "unset" and also a real place in the Atlantic', () => {
    expect(parseGeocode('0, 0')).toBeNull()
    expect(parseGeocode('0.0,0.0')).toBeNull()
  })

  it('refuses a point outside Nepal rather than plotting it confidently', () => {
    expect(parseGeocode('51.5074, -0.1278')).toBeNull() // London
    expect(parseGeocode('83.458637, 27.668509')).toBeNull() // lat/lon swapped
    expect(isInNepal(27.7, 85.3)).toBe(true)
    expect(isInNepal(0, 0)).toBe(false)
  })

  it('tolerates the punctuation reference data picks up over time', () => {
    expect(parseGeocode('(27.7, 85.3)')).toEqual({ latitude: 27.7, longitude: 85.3 })
    expect(parseGeocode('[27.7; 85.3]')).toEqual({ latitude: 27.7, longitude: 85.3 })
  })

  it('measures the distance a buyer is quoted', () => {
    const km = distanceKm({ latitude: 27.668509, longitude: 83.458637 }, { latitude: 27.6866, longitude: 85.3454 })
    expect(km).toBeGreaterThan(180)
    expect(km).toBeLessThan(195)
  })
})

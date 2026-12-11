/**
 * Where a parcel is going.
 *
 * Both the quote route and the order route used to resolve the destination with
 * `centroidFor(product.location)` whenever the buyer had not dropped a map pin — which is the
 * SELLER's town, not the buyer's. Origin and destination were then the same place, so a
 * Butwal-to-Kathmandu order measured about two kilometres, the service-area cap compared a seller
 * against themselves, and the fallback price came out at the Rs 150 minimum fare for a journey of
 * roughly 230 km.
 *
 * Nothing in the type system objects to measuring a point against itself, so these tests are the
 * only thing standing between that bug and a return.
 */
import { destinationFor } from '@/lib/geoQuote'
import { CITY_CENTROIDS, DELIVERY, haversineKm } from '@/lib/pricing'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The slice of the admin client `destinationFor` touches. */
function stubAdmin(row: Record<string, unknown> | null, opts: { noCoordinateColumns?: boolean } = {}) {
  const calls: string[] = []
  const admin: any = {
    from: () => ({
      select: (cols: string) => {
        calls.push(cols)
        return {
          ilike: () => ({
            maybeSingle: async () => {
              // Mirrors PostgREST before migration 021: selecting a column that is not there is an
              // error VALUE, not a throw.
              if (opts.noCoordinateColumns && cols.includes('latitude')) {
                return { data: null, error: { code: '42703' } }
              }
              return { data: row, error: null }
            },
          }),
        }
      },
    }),
  }
  return { admin, calls }
}

describe('destinationFor', () => {
  it('uses the branch coordinates NCM gave us', async () => {
    const { admin } = stubAdmin({ latitude: 27.7351, longitude: 85.3416, district: 'Kathmandu' })
    expect(await destinationFor(admin, 'KAPAN')).toEqual({ lat: 27.7351, lon: 85.3416, estimated: false })
  })

  it('falls back to the branch district when the branch has no geocode', async () => {
    const { admin } = stubAdmin({ latitude: null, longitude: null, district: 'Kathmandu' })
    const dest = await destinationFor(admin, 'KAPAN')
    expect(dest.estimated).toBe(true)
    expect(haversineKm(dest, CITY_CENTROIDS.kathmandu)).toBeLessThan(20)
  })

  it('still answers before migration 021 adds the coordinate columns', async () => {
    const { admin, calls } = stubAdmin({ district: 'Kathmandu' }, { noCoordinateColumns: true })
    const dest = await destinationFor(admin, 'KAPAN')
    // It asked again without the columns rather than losing the district with them.
    expect(calls.some((c) => !c.includes('latitude'))).toBe(true)
    expect(haversineKm(dest, CITY_CENTROIDS.kathmandu)).toBeLessThan(20)
  })

  it('reads the branch name when the row is missing entirely', async () => {
    const { admin } = stubAdmin(null)
    const dest = await destinationFor(admin, 'BUTWAL')
    expect(haversineKm(dest, CITY_CENTROIDS.butwal)).toBeLessThan(20)
  })

  it('never lands on the seller: Butwal to Kathmandu is a long way', async () => {
    const { admin } = stubAdmin({ latitude: 27.7351, longitude: 85.3416, district: 'Kathmandu' })
    const seller = CITY_CENTROIDS.butwal
    const km = haversineKm(seller, await destinationFor(admin, 'KAPAN'))
    // The bug produced ~2 km for exactly this order.
    expect(km).toBeGreaterThan(150)
  })
})

describe('the service-area cap', () => {
  it('is shorter than the distance between the two launch cities', () => {
    // This is why the cap cannot be allowed to refuse a route NCM has already priced: left in front
    // of the courier it would reject every order between the two cities the site launched in.
    const km = haversineKm(CITY_CENTROIDS.butwal, CITY_CENTROIDS.kathmandu)
    expect(km).toBeGreaterThan(DELIVERY.maxKm)
  })
})

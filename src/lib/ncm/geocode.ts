/**
 * Parsing NCM's `geocode` field.
 *
 * It arrives as one string — "27.668509, 83.458637" — and it is the only thing that lets a buyer's
 * tracking screen say where their parcel is rather than merely what happened to it.
 *
 * Everything here refuses rather than guesses. A branch whose coordinates we cannot read is a
 * branch we draw no point for, because a point in the wrong place is worse than an honest gap: a
 * buyer reads a map as fact and waits on it.
 *
 * Nepal's bounding box is the sanity check. NCM has given us "0, 0" and empty strings before, and
 * both would otherwise plot confidently in the Gulf of Guinea.
 */

/** Nepal, generously bounded. Anything outside is not a Nepali branch and is not plotted. */
export const NEPAL_BOUNDS = { minLat: 26.3, maxLat: 30.5, minLon: 80.0, maxLon: 88.3 } as const

export interface Coordinates {
  latitude: number
  longitude: number
}

export function isInNepal(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= NEPAL_BOUNDS.minLat &&
    lat <= NEPAL_BOUNDS.maxLat &&
    lon >= NEPAL_BOUNDS.minLon &&
    lon <= NEPAL_BOUNDS.maxLon
  )
}

/**
 * Reads NCM's geocode string into coordinates, or null when it cannot be trusted.
 *
 * Accepts the comma-separated pair NCM documents, and tolerates extra whitespace, a semicolon
 * separator, and a surrounding pair of brackets or parentheses, because reference data acquires
 * those over time. Anything else — one number, three numbers, "0,0", a point outside Nepal — is
 * null.
 */
export function parseGeocode(raw: unknown): Coordinates | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^[[(]|[\])]$/g, '').trim()
  if (!cleaned) return null

  const parts = cleaned.split(/\s*[,;]\s*/).filter((p) => p !== '')
  if (parts.length !== 2) return null

  const latitude = Number(parts[0])
  const longitude = Number(parts[1])
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null

  // "0, 0" is NCM's way of saying "unset". It is also a real place, which is the problem.
  if (latitude === 0 && longitude === 0) return null
  if (!isInNepal(latitude, longitude)) return null

  return { latitude, longitude }
}

/** Great-circle distance in km. Used for the map's zoom and the "x km away" line. */
export function distanceKm(a: Coordinates, b: Coordinates): number {
  const R = 6371
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

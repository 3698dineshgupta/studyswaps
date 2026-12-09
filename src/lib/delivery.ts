import { LAUNCH_CITIES } from '@/lib/cities'
/**
 * Delivery on the client: what the buyer enters at checkout, and how it's validated / shown.
 *
 * StudySwaps is the mediator — we collect from the seller and deliver to the buyer's address;
 * they never meet. Pricing lives in lib/pricing.ts (Rs 150 up to 10 km, +Rs 25 per extra km) and is
 * always recomputed on the server from a SIGNED address, so nothing here can change what is charged.
 */

/** Cities we launched in — used for filters and location labels on listings. */
export const SERVICE_CITIES = LAUNCH_CITIES.map((c) => c.name)

/** An address returned by our search (signed by the server). */
export interface PlaceSelection {
  label: string
  lat: number
  lon: number
  city?: string
  sig: string
}

/**
 * An Upaya delivery area. Kept for orders placed before the courier switch; new orders use a branch.
 */
export interface AreaSelection {
  areaId: number
  areaName: string
  searchTitle: string
  hubName?: string
}

/**
 * An NCM branch, chosen from NCM's own list via /api/delivery/branches.
 *
 * This is the whole of addressing now. NCM routes a parcel from one branch to another, so picking
 * from their list IS the address — nothing is matched afterwards, and two neighbourhoods sharing a
 * name cannot send a parcel to the wrong one. Only the name comes back from the browser; everything
 * the rate depends on is re-read server-side from our own branch cache.
 */
export interface BranchSelection {
  name: string
  district?: string
  coveredAreas?: string
}

/** What checkout collects (client state). */
export interface DeliverySelection {
  /** The NCM branch that covers the buyer's address. Required. */
  branch: BranchSelection | null
  /**
   * Optional map point. Not used to address the parcel any more; it still drives the distance shown
   * on screen, city filtering, and the fallback price if Upaya's rate call fails.
   */
  place: PlaceSelection | null
  /** House / building / street details */
  address_line: string
  landmark: string
}

export const initialDelivery: DeliverySelection = { branch: null, place: null, address_line: '', landmark: '' }

/** Returns an error message for the current selection, or null when it is complete. */
export function validateDelivery(d: DeliverySelection): string | null {
  if (!d.branch) return 'Choose the branch that covers your address'
  if (d.address_line.trim().length < 5) return 'Enter your house / street details'
  if (d.landmark.trim().length < 3) return 'Add a landmark so our rider can find you'
  return null
}

/** Short human summary for the review step. */
export function describeDelivery(d: DeliverySelection): { title: string; detail: string } {
  if (!d.branch) return { title: 'Home delivery', detail: '—' }
  return {
    title: 'Home delivery',
    detail: `${d.address_line.trim()} — near ${d.landmark.trim()} (${d.branch.name} branch)`,
  }
}

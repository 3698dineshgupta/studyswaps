/**
 * The seller's pickup address, written and read back.
 *
 * `product_pickups.address` is one column holding two facts: the street the rider knocks at, and
 * the branch the parcel is routed through. Both halves of that packing live here, together, so a
 * change to how we write it cannot silently break how we read it — which is the whole bug class
 * this module exists to close.
 */

/** How the address column is composed when a listing is published. */
export function storePickupAddress(street: string, branchOrLabel: string | null | undefined): string {
  return [street.trim(), (branchOrLabel ?? '').trim()].filter(Boolean).join(', ')
}

/**
 * Recovers just the street, for pre-filling a seller's next listing.
 *
 * If the stored value does not end in the branch we expect, we hand back the whole string rather
 * than cut at a guess: a seller trimming one field beats a seller finding it mysteriously blank.
 */
export function streetFromStoredAddress(address: string | null | undefined, branch: string | null | undefined): string {
  const a = (address ?? '').trim()
  const b = (branch ?? '').trim()
  if (!a || !b) return a
  const tail = `, ${b}`
  return a.toLowerCase().endsWith(tail.toLowerCase()) ? a.slice(0, a.length - tail.length).trim() : a
}

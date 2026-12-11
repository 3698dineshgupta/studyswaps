/**
 * Which documents prove a seller is who they say they are — the ONE list, shared by the server
 * validator and the upload UI.
 *
 * This was two lists: `lib/identity.ts` (server, Zod enum) and `DocumentUpload.tsx` (browser, with
 * icons). They agreed by luck. The same duplication in the NCM branch reader silently stored 649
 * rows of nulls, so the list lives here instead: `lib/identity.ts` pulls server-side, the component
 * pulls the labels and attaches its own icons.
 *
 * Client-safe on purpose — no `sharp`, no server imports — so a browser bundle can import it.
 *
 * Nothing here says "student". Anyone over 16 may sell on StudySwaps, so the question is whether a
 * real, checkable person stands behind the listing, not where they study. A college ID still counts
 * — it is simply one document among several rather than the only one that works.
 */

export const DOCUMENT_TYPES = [
  { id: 'CITIZENSHIP', label: 'Citizenship certificate' },
  { id: 'NATIONAL_ID', label: 'National ID card' },
  { id: 'DRIVING_LICENCE', label: "Driving licence" },
  { id: 'PASSPORT', label: 'Passport' },
  { id: 'COLLEGE_ID', label: 'College / University ID' },
  { id: 'SCHOOL_ID', label: 'School ID' },
] as const

export type DocumentType = (typeof DOCUMENT_TYPES)[number]['id']
export const DOCUMENT_TYPE_IDS = DOCUMENT_TYPES.map((d) => d.id) as DocumentType[]

export const documentLabel = (id: string) => DOCUMENT_TYPES.find((d) => d.id === id)?.label ?? id

/**
 * The `verification_method` enum in the database predates the licence and passport options, so a
 * database without `supabase/run-022-identity-document-types.sql` rejects those two values.
 *
 * Rather than refuse a verification the seller filled in correctly, the submit route stores the
 * nearest value the old enum does hold and keeps the document the seller actually showed in the
 * audit log. Reviewers see the real document either way — they look at the photo.
 */
export const LEGACY_METHOD: Record<string, string> = {
  DRIVING_LICENCE: 'NATIONAL_ID',
  PASSPORT: 'NATIONAL_ID',
}

import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { isOwnCloudinaryProductUrl } from '@/lib/cloudinary'
import { rateLimit, LIMITS } from '@/lib/security/rateLimit'
import { logSecurity } from '@/lib/security/log'
import { verifyImage } from '@/lib/security/imageCheck'
import { getSupabaseImageUrl } from '@/lib/utils'
import { isAiConfigured, mediaTypeForFormat, suggestFromPhoto } from '@/lib/ai/listingVision'
import { z } from 'zod'

/**
 * POST /api/seller/listing-suggest — read a photo the seller has just uploaded and suggest the
 * listing details, so most of the form is filled before they type anything.
 *
 * The seller sends back the same `ref` that /api/products/photos returned. We never accept a URL
 * from the browser: a ref must be one of OUR Cloudinary product URLs, or a path inside this
 * seller's own storage folder. Anything else and this endpoint becomes a way to make our server
 * fetch arbitrary addresses on someone's behalf, which is the whole of SSRF.
 */
export const maxDuration = 30

const body = z.object({ ref: z.string().min(1).max(500) })

/** The same trust rule /api/products applies to a photo ref when publishing. One rule, two doors. */
const trustedRef = (ref: string, profileId: string) =>
  ref.startsWith('https://') ? isOwnCloudinaryProductUrl(ref) : ref.startsWith(`${profileId}/`) && !ref.includes('..')

const MAX_BYTES = 6 * 1024 * 1024

export async function POST(request: NextRequest) {
  try {
    if (!isAiConfigured()) {
      // Not an error the seller caused, and not worth a scary page: the form falls back to typing.
      return NextResponse.json({ suggestion: null, error: 'Photo auto-fill is not switched on yet.' }, { status: 200 })
    }

    const supabase = await createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: profile } = await supabase
      .from('profiles')
      .select('id, verification_status, account_status')
      .eq('auth_user_id', user.id)
      .single()
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    if (profile.verification_status !== 'VERIFIED') return NextResponse.json({ error: 'Only verified students can list items' }, { status: 403 })
    if (profile.account_status !== 'ACTIVE') return NextResponse.json({ error: 'Your account is not active' }, { status: 403 })

    const limited = await rateLimit(request, LIMITS.aiAssist, user.id)
    if (limited) return limited

    const parsed = body.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'No photo reference received' }, { status: 400 })
    const ref = parsed.data.ref

    if (!trustedRef(ref, profile.id)) {
      logSecurity('upload_rejected', request, { userId: user.id, reason: 'listing-suggest: untrusted photo ref' })
      return NextResponse.json({ error: 'That photo is not one of yours' }, { status: 400 })
    }

    // Fetch our own copy of the photo. It is public (Cloudinary CDN or the public bucket), so this
    // is a plain GET — but we still check the bytes rather than the headers before using them.
    const url = getSupabaseImageUrl(ref)
    if (!/^https:\/\//.test(url)) return NextResponse.json({ error: 'That photo is not available yet' }, { status: 400 })

    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return NextResponse.json({ suggestion: null, error: 'We could not open that photo. Please fill the details in yourself.' }, { status: 200 })

    const bytes = await res.arrayBuffer()
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
      return NextResponse.json({ suggestion: null, error: 'That photo is too large to read automatically.' }, { status: 200 })
    }

    // verifyImage reads the real file header; a Content-Type can say anything.
    const file = new File([bytes], 'photo', { type: res.headers.get('content-type') || 'image/jpeg' })
    const verdict = await verifyImage(file)
    if (!verdict.ok) {
      logSecurity('upload_rejected', request, { userId: user.id, reason: `listing-suggest: ${verdict.error}` })
      return NextResponse.json({ error: verdict.error }, { status: 400 })
    }

    // The media type comes from the format sharp found in the bytes, not from the header: the
    // model is told what the photo IS, which is the same thing verifyImage just vouched for.
    const mediaType = mediaTypeForFormat(verdict.format)
    if (!mediaType) {
      return NextResponse.json({ suggestion: null, error: 'That photo format cannot be read automatically.' }, { status: 200 })
    }

    const { suggestion, error } = await suggestFromPhoto({
      base64: Buffer.from(bytes).toString('base64'),
      mediaType,
    })
    return NextResponse.json({ suggestion, error }, { status: 200 })
  } catch (error) {
    console.error('[API] listing-suggest error:', error)
    // Still a 200: the form treats this as "no suggestion", and the seller types as before.
    return NextResponse.json({ suggestion: null, error: 'Auto-fill could not run. Please fill the details in yourself.' }, { status: 200 })
  }
}

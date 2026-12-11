import { cn } from '@/lib/utils'

/**
 * The StudySwaps mark.
 *
 * Drawn rather than loaded: the old mark was a 1.1 MB raster of a dark-green cap on transparency,
 * which meant it had to be given a white tile to survive a dark surface, it softened on retina at
 * header size, and — once the palette moved to violet — it was the one green thing left on every
 * screen. As inline SVG it is a few hundred bytes, stays crisp at 24px and at 240px, and inherits
 * the system it belongs to.
 *
 * The idea is unchanged: a graduation cap over a book, inside the swap arc that gives the name its
 * second half. On a violet tile it reads as an app icon, which is what the top-left of a shop front
 * should look like on a phone.
 */
export function BrandMark({ className, priority }: { className?: string; priority?: boolean }) {
  // `priority` is kept for call-site compatibility with the old <Image>; inline SVG needs no preload.
  void priority
  return (
    <svg
      viewBox="0 0 48 48"
      role="img"
      aria-label="StudySwaps"
      className={cn('h-9 w-auto shrink-0', className)}
    >
      <defs>
        <linearGradient id="ss-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#8E6BEE" />
          <stop offset="55%" stopColor="#673DE6" />
          <stop offset="100%" stopColor="#4A24B8" />
        </linearGradient>
      </defs>

      <rect width="48" height="48" rx="13" fill="url(#ss-tile)" />
      {/* The specular top edge, so the tile reads as lit rather than filled */}
      <path d="M13 0h22a13 13 0 0113 13v3C44 9 36 5 24 5S4 9 4 16v-3A13 13 0 0113 0z" fill="#FFFFFF" opacity=".18" />

      {/* The cap: board, body, and a sun tassel that carries the accent colour. At 32px a cap
          and a tassel is all that survives — an extra swap arc turned to mud, so the swap lives
          in the wordmark instead. */}
      <path d="M24 10L38.5 16.8 24 23.6 9.5 16.8 24 10z" fill="#FFFFFF" />
      <path d="M16.4 20.3v7.2c0 2.9 3.4 4.8 7.6 4.8s7.6-1.9 7.6-4.8v-7.2L24 25.1l-7.6-4.8z" fill="#FFFFFF" opacity=".8" />
      <path d="M38.5 16.8v10.4" stroke="#FFC857" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="38.5" cy="30.4" r="2.6" fill="#FFC857" />
    </svg>
  )
}

/** Wordmark as live text (sharp at any size). `tone="dark"` lightens it for dark backgrounds. */
export function Wordmark({ className, tone = 'light' }: { className?: string; tone?: 'light' | 'dark' }) {
  return (
    <span className={cn('font-display font-extrabold tracking-tight', className)}>
      <span className={tone === 'dark' ? 'text-white' : 'text-violet-900'}>Study</span>
      <span className={tone === 'dark' ? 'text-sun' : 'text-violet-600'}>Swaps</span>
    </span>
  )
}

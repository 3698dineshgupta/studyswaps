import Link from 'next/link'
import { BadgeCheck, MessageCircle, Phone, ShieldCheck, Truck } from 'lucide-react'
import { APP_NAME, SUPPORT_PHONE_DISPLAY, supportWhatsAppUrl } from '@/lib/constants'
import { footerLandingLinks } from '@/lib/landing'
import { BrandMark, Wordmark } from '@/components/brand/Logo'

const GROUPS: { title: string; links: [string, string][] }[] = [
  { title: 'Marketplace', links: [['Browse', '/browse'], ['Sell an item', '/sell'], ['Get verified', '/verify']] },
  { title: 'Browse by city', links: footerLandingLinks() },
  { title: 'How it works', links: [['How StudySwaps works', '/how-it-works'], ['Delivery & fees', '/policies#delivery'], ['Payments', '/policies#payments'], ['Seller payouts', '/policies#payouts']] },
  { title: 'Policies', links: [['Terms of use', '/policies#terms'], ['Privacy policy', '/policies#privacy'], ['Refunds & returns', '/policies#refunds'], ['Prohibited items', '/policies#prohibited']] },
]

/** The three promises, repeated here because the footer is where a hesitant buyer ends up. */
const PROMISES: { Icon: typeof ShieldCheck; label: string }[] = [
  { Icon: BadgeCheck, label: 'Every seller ID-verified' },
  { Icon: Truck, label: 'We collect & deliver' },
  { Icon: ShieldCheck, label: 'Paid securely via eSewa' },
]

/**
 * Site-wide footer: navigation, every policy one tap away, and a way to reach a human.
 *
 * Deep rather than the pale strip it was. A footer is the last thing on every page, so a washed-out
 * one makes the whole site feel like it trails off — this one closes the page instead: forest
 * gradient, two jade/lime light pools drifting behind it, a hairline gradient top edge, and the
 * logo on a paper tile (the asset is dark green on transparent, so it would vanish on the dark).
 *
 * Still a server component — no interactivity here, and the footer should never cost client JS.
 */
export default function SiteFooter() {
  const year = new Date().getFullYear()

  return (
    <footer className="relative mt-16 overflow-hidden bg-violet-900 text-paper">
      {/* Light. Two drifting pools plus a static top-left wash, all behind the content. */}
      <div className="light-pool pointer-events-none absolute inset-0" aria-hidden />
      <div
        className="pointer-events-none absolute -left-24 top-0 h-80 w-80 animate-drift rounded-full bg-violet/30 blur-[90px]"
        aria-hidden
      />
      <div
        className="pointer-events-none absolute -right-20 bottom-0 h-72 w-72 animate-glow-pulse rounded-full bg-sun/20 blur-[90px]"
        aria-hidden
      />
      {/* The hairline that reads as machined rather than drawn */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-sun/70 to-transparent"
        aria-hidden
      />

      {/* The fixed bottom nav covers the last 4rem on a phone, so the footer clears it itself
          rather than relying on each page to pad around it. */}
      <div className="page-container relative pb-[7rem] pt-12 sm:pt-14 lg:pb-14">
        <div className="grid gap-10 lg:grid-cols-[1.3fr_repeat(4,1fr)] lg:gap-8">
          {/* Brand */}
          <div>
            {/* The mark is drawn, so on this dark panel it needs no white tile to survive. */}
            <span className="flex items-center gap-3">
              <BrandMark className="h-11" />
              <Wordmark tone="dark" className="text-2xl" />
            </span>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-paper/70">
              Buy and sell second-hand with ID-verified sellers. We collect and deliver — buyer and
              seller never have to meet.
            </p>

            <ul className="mt-5 space-y-2">
              {PROMISES.map(({ Icon, label }) => (
                <li key={label} className="flex items-center gap-2.5 text-[13px] font-semibold text-paper/85">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sun/15 text-sun ring-1 ring-inset ring-sun/25">
                    <Icon className="h-[15px] w-[15px]" />
                  </span>
                  {label}
                </li>
              ))}
            </ul>
          </div>

          {/* Navigation */}
          {GROUPS.map((g) => (
            <nav key={g.title} aria-label={g.title}>
              <p className="mb-3.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-sun">{g.title}</p>
              <ul className="space-y-2.5">
                {g.links.map(([label, href]) => (
                  <li key={label}>
                    <Link
                      href={href}
                      className="group inline-flex items-center gap-1.5 text-sm text-paper/70 transition-colors hover:text-paper"
                    >
                      <span className="h-1 w-0 rounded-full bg-sun transition-all duration-300 group-hover:w-2.5" aria-hidden />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Support — the footer is where someone goes when something has gone wrong */}
        <div className="lux-border mt-11 flex flex-col gap-4 rounded-2xl bg-violet-800/60 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-display text-base font-bold text-paper">Need a hand with an order?</p>
            <p className="mt-0.5 text-sm text-paper/65">
              Message us on WhatsApp with your order number — we answer during the day, Nepal time.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <a
              href={supportWhatsAppUrl(`Hi ${APP_NAME} support, I need help with an order.`)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 items-center gap-2 rounded-full bg-gradient-to-br from-violet-600 via-violet-700 to-violet-900 px-5 text-sm font-bold text-white shadow-[0_10px_26px_-8px_rgba(103,61,230,0.7),inset_0_1px_0_0_rgba(255,255,255,0.28)] transition-all hover:brightness-110"
            >
              <MessageCircle className="h-4 w-4" /> WhatsApp support
            </a>
            <a
              href={`tel:+${SUPPORT_PHONE_DISPLAY.replace(/[^\d]/g, '')}`}
              className="inline-flex h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-paper/80 ring-1 ring-inset ring-paper/20 transition-colors hover:bg-paper/10 hover:text-paper"
            >
              <Phone className="h-4 w-4" /> {SUPPORT_PHONE_DISPLAY}
            </a>
          </div>
        </div>

        {/* Bottom bar */}
        <div className="mt-8 flex flex-col gap-3 border-t border-paper/10 pt-6 text-xs text-paper/55 sm:flex-row sm:items-center sm:justify-between">
          <p>
            © {year} {APP_NAME}. Kathmandu &amp; Butwal, Nepal.
          </p>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link href="/policies#terms" className="transition-colors hover:text-paper">Terms</Link>
            <Link href="/policies#privacy" className="transition-colors hover:text-paper">Privacy</Link>
            <Link href="/policies#prohibited" className="transition-colors hover:text-paper">Prohibited items</Link>
            <span className="text-paper/40">Prices in NPR</span>
          </p>
        </div>
      </div>
    </footer>
  )
}

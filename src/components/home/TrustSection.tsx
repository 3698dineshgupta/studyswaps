'use client';

import Link from 'next/link';
import { motion } from 'motion/react';
import { BadgeCheck, Eye, LockKeyhole, MapPin, Star } from 'lucide-react';
import { RevealGroup, RevealItem } from '@/components/ui/Reveal';
import SectionHeading from './SectionHeading';
import { SPRING } from '@/lib/motion';

const FEATURES = [
  { Icon: BadgeCheck, title: 'Verified Sellers', text: 'Every seller passes a live ID check before they can list.' },
  { Icon: LockKeyhole, title: 'Secure Payments', text: 'Pay with eSewa. Funds are released to the seller only after delivery.' },
  { Icon: MapPin, title: 'Doorstep Delivery', text: 'We collect from the seller and bring it to your address — no meetups.' },
  { Icon: Eye, title: 'Transparent Listings', text: 'Honest condition labels, real photos and clear pricing.' },
  { Icon: Star, title: 'Seller Ratings', text: 'Ratings and reviews from buyers who already bought.' },
];

export default function TrustSection() {
  return (
    <section aria-labelledby="trust-heading" className="aurora page-container py-10 sm:py-20">
      <SectionHeading align="center" eyebrow="Trust" title="Buy with confidence" text="A marketplace with real checks on both sides — with safety designed in, not bolted on." />
      <span id="trust-heading" className="sr-only">Why people trust StudySwaps</span>
      <RevealGroup className="grid gap-2.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-5" gap={0.08}>
        {FEATURES.map(({ Icon, title, text }) => (
          <RevealItem key={title}>
            <motion.div whileHover={{ y: -4 }} transition={SPRING.soft} className="group flex h-full items-start gap-3.5 rounded-2xl border border-gray-200/70 bg-paper p-4 shadow-soft transition-shadow hover:shadow-lift sm:block sm:p-6">
              {/* A phone reads these as a list, so the icon sits beside the words rather than above
                  them: five stacked cards with a 44px icon block each is most of a screen spent on
                  furniture. From the tablet up there is room for the stacked shape. */}
              <span className="mb-0 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600 transition-all duration-300 group-hover:scale-110 group-hover:bg-violet-900 group-hover:text-white sm:mb-4 sm:h-11 sm:w-11">
                <Icon className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-[15px] font-semibold text-ink sm:text-base">{title}</h3>
                <p className="mt-1 text-[13px] leading-snug text-ink-muted sm:mt-1.5 sm:text-sm sm:leading-relaxed">{text}</p>
              </div>
            </motion.div>
          </RevealItem>
        ))}
      </RevealGroup>
      <p className="mt-6 text-center text-sm">
        <Link href="/how-it-works" className="font-semibold text-violet-600 underline-offset-2 hover:underline">How StudySwaps works</Link>
      </p>
    </section>
  );
}

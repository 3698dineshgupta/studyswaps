'use client';

import Link from 'next/link';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowRight, Camera, Coins, Zap } from 'lucide-react';
import { ProductIllustration } from '@/components/hero/HeroIllustrations';
import type { IllustrationKey } from '@/components/hero/types';
import { Reveal } from '@/components/ui/Reveal';

/**
 * Floating decoration — positions in % of the panel, each with its own drift.
 *
 * All of it is tablet-and-up. On a 390px screen these were landing squarely on the headline, which
 * is the single loudest way a page can look unfinished. The phone gets the row below instead: the
 * same illustrations, in a band under the button where they cannot collide with type.
 */
const FLOATERS: { key: IllustrationKey; className: string; size: string; delay: number; rotate: number }[] = [
  { key: 'textbook', className: 'left-[2%] top-[14%] hidden sm:block', size: 'h-28 w-28', delay: 0, rotate: -10 },
  { key: 'laptop', className: 'right-[3%] top-[10%] hidden sm:block', size: 'h-36 w-36', delay: 1.2, rotate: 8 },
  { key: 'headphones', className: 'left-[9%] bottom-[8%] hidden sm:block', size: 'h-24 w-24', delay: 2.1, rotate: -6 },
  { key: 'calculator', className: 'right-[12%] bottom-[6%] hidden sm:block', size: 'h-24 w-24', delay: 0.7, rotate: 10 },
  { key: 'backpack', className: 'left-[24%] top-[4%] hidden lg:block', size: 'h-20 w-20', delay: 1.7, rotate: 6 },
];

/** The phone's illustration band: decoration that sits beside the words rather than over them. */
const PHONE_ART: IllustrationKey[] = ['textbook', 'laptop', 'headphones', 'calculator'];

const STEPS = [
  { Icon: Camera, text: 'Snap a few photos' },
  { Icon: Coins, text: 'Set your price' },
  { Icon: Zap, text: 'We handle the handover' },
];

export default function SellCta() {
  const reduced = useReducedMotion();
  return (
    <section aria-labelledby="sell-heading" className="page-container py-8 sm:py-14">
      <Reveal>
        <div className="relative isolate overflow-hidden rounded-[2rem] bg-ink px-5 py-10 text-center sm:px-12 sm:py-24">
          {/* soft glows */}
          <div className="pointer-events-none absolute -left-20 -top-24 h-72 w-72 rounded-full bg-violet blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 -right-16 h-72 w-72 rounded-full bg-sun/25 blur-3xl" />
          <div className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:radial-gradient(#fff_1px,transparent_1px)] [background-size:22px_22px]" />

          {FLOATERS.map((f, i) => (
            <motion.div
              key={f.key}
              aria-hidden
              className={`absolute ${f.className} ${f.size} drop-shadow-[0_18px_22px_rgba(0,0,0,0.35)]`}
              style={{ rotate: f.rotate }}
              animate={reduced ? undefined : { y: [0, -12, 0], rotate: [f.rotate, f.rotate + 4, f.rotate] }}
              transition={{ duration: 5 + i * 0.7, repeat: Infinity, ease: 'easeInOut', delay: f.delay }}
            >
              <ProductIllustration name={f.key} className="h-full w-full" />
            </motion.div>
          ))}

          <div className="relative mx-auto max-w-2xl">
            <h2 id="sell-heading" className="font-display text-[26px] font-extrabold leading-[1.15] tracking-tight text-white sm:text-5xl">
              Have something you don&apos;t use anymore?
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-[14.5px] leading-relaxed text-gray-300 sm:mt-4 sm:text-lg">
              Turn your unused books, electronics and hostel items into cash.
            </p>

            <ul className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-gray-300">
              {STEPS.map(({ Icon, text }) => (
                <li key={text} className="flex items-center gap-2"><Icon className="h-4 w-4 text-sun" /> {text}</li>
              ))}
            </ul>

            <motion.div className="mt-9 inline-block" whileHover={{ y: -2 }} whileTap={{ scale: 0.97 }}>
              <Link href="/sell" className="sheen group inline-flex h-14 items-center gap-2 rounded-full bg-gradient-to-br from-sun via-sun to-sun-600 px-9 text-base font-extrabold text-sun-ink shadow-[0_18px_40px_-12px_rgba(255,200,87,0.55)] transition-colors hover:bg-sun-600">
                Start Selling
                <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
              </Link>
            </motion.div>

            {/* Phones only: the art as a row, where it decorates instead of obscuring. */}
            <ul aria-hidden className="mt-8 flex items-end justify-center gap-3 sm:hidden">
              {PHONE_ART.map((key, i) => (
                <motion.li
                  key={key}
                  className="h-14 w-14 drop-shadow-[0_12px_16px_rgba(0,0,0,0.35)]"
                  animate={reduced ? undefined : { y: [0, -7, 0] }}
                  transition={{ duration: 4.2 + i * 0.5, repeat: Infinity, ease: 'easeInOut', delay: i * 0.35 }}
                >
                  <ProductIllustration name={key} className="h-full w-full" />
                </motion.li>
              ))}
            </ul>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

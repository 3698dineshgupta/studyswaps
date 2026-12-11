'use client';

import { motion } from 'motion/react';
import { Loader2, RotateCcw, Sparkles, Wand2 } from 'lucide-react';
import { FIELD_LABELS, type DetailFields } from '@/lib/ai/suggestion';
import { DURATION, EASE } from '@/lib/motion';

export type AutoFillState = 'idle' | 'reading' | 'filled' | 'unavailable';

interface Props {
  state: AutoFillState;
  /** Which fields were filled from the photo (not from the seller's last listing). */
  filled: (keyof DetailFields)[];
  /** What the model wanted the seller to double-check, or why it could not help. */
  note: string | null;
  /** Reverts only the fields the photo filled, leaving anything the seller typed alone. */
  onUndo: () => void;
}

/** "title, description and category" — an Oxford-free list that reads like a sentence. */
function listFields(keys: (keyof DetailFields)[]): string {
  const names = keys.map((k) => FIELD_LABELS[k]);
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The one line a seller reads about auto-fill.
 *
 * It says plainly what was changed and by what, because a form that fills itself without saying so
 * is unsettling — and because the seller is the one who answers for what gets published. Undo is
 * always offered: the suggestion is a starting point, not a verdict.
 */
export default function AutoFillBanner({ state, filled, note, onUndo }: Props) {
  if (state === 'idle') return null;

  if (state === 'reading') {
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-sm text-violet-900" aria-live="polite">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
        <span className="font-medium">Reading your photo to fill these in…</span>
      </div>
    );
  }

  if (state === 'unavailable') {
    return (
      <div className="rounded-2xl border border-gray-200 bg-gray-50/80 px-4 py-3 text-sm text-ink-soft" aria-live="polite">
        <span className="font-medium">{note || 'We could not fill these in from your photo — please type them below.'}</span>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DURATION.normal, ease: EASE }}
      className="rounded-2xl border border-violet-100 bg-violet-50 p-4 text-sm text-violet-900"
      aria-live="polite"
    >
      <div className="flex items-start gap-3">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {filled.length ? <>We filled in your {listFields(filled)} from your photo.</> : <>Your photo matched what you had already typed.</>}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-violet-900/90">
            Read it over and change anything that is wrong — this is what buyers will see, and it is your listing, not ours.
            {note ? <> {note}</> : null}
          </p>
        </div>
        {filled.length > 0 && (
          <button
            type="button"
            onClick={onUndo}
            className="flex shrink-0 items-center gap-1.5 rounded-full bg-paper px-3 py-1.5 text-xs font-bold text-violet-900 ring-1 ring-violet-300 transition-colors hover:bg-violet-100"
          >
            <RotateCcw className="h-3 w-3" /> Undo
          </button>
        )}
      </div>
    </motion.div>
  );
}

/** Shown on the photo step so a seller knows the upload is about to do some of their typing. */
export function AutoFillPromise() {
  return (
    <p className="flex items-start gap-2 rounded-2xl border border-violet-100 bg-violet-50 px-4 py-3 text-xs leading-relaxed text-violet-900">
      <Wand2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        Once your first photo is up we read it and fill in the title, description, category, condition and weight for you.
        You can change every one of them, and we never guess your price.
      </span>
    </p>
  );
}

'use client'

import { Check, Truck, Wallet } from 'lucide-react'
import { canOfferFreeDelivery, commissionFor, DELIVERY } from '@/lib/pricing'
import { cn, formatPrice } from '@/lib/utils'

/**
 * Weight, and who pays the courier.
 *
 * Both belong to the person holding the item. Weight because the courier prices by it and nobody
 * else can know it; who pays because offering free delivery is a pricing decision, the same kind as
 * setting the price itself.
 */

/** Rough weights, so a seller can answer without finding scales. The hub re-weighs anyway. */
const PRESETS: { kg: number; label: string; hint: string }[] = [
  { kg: 0.5, label: '0.5 kg', hint: 'A notebook, a phone' },
  { kg: 1, label: '1 kg', hint: 'A textbook' },
  { kg: 2, label: '2 kg', hint: 'Two or three books' },
  { kg: 5, label: '5 kg', hint: 'A laptop with its charger' },
  { kg: 10, label: '10 kg', hint: 'A small appliance' },
  { kg: 25, label: '25 kg', hint: 'Furniture, a bicycle' },
]

export default function DeliveryChoice({
  weightKg,
  onWeight,
  paidBy,
  onPaidBy,
  price,
  labelClass,
  fieldClass,
}: {
  weightKg: string
  onWeight: (v: string) => void
  paidBy: 'BUYER' | 'SELLER'
  onPaidBy: (v: 'BUYER' | 'SELLER') => void
  price: number
  labelClass: string
  fieldClass: string
}) {
  const typical = DELIVERY.baseFee
  const affordable = canOfferFreeDelivery(price, typical)
  const net = Math.round((price - commissionFor(price)) * 100) / 100

  return (
    <div className="space-y-5">
      <div>
        <label className={labelClass} htmlFor="wt">How heavy is it, roughly?</label>
        <div className="mb-2.5 flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.kg}
              type="button"
              onClick={() => onWeight(String(p.kg))}
              className={cn(
                'rounded-xl border px-3 py-2 text-left transition-colors',
                Number(weightKg) === p.kg
                  ? 'border-violet-900 bg-violet-900 text-paper'
                  : 'border-gray-200 bg-paper hover:border-violet-900/40',
              )}
            >
              <span className="block text-sm font-bold">{p.label}</span>
              <span className={cn('block text-[11px]', Number(weightKg) === p.kg ? 'text-violet-300' : 'text-ink-muted')}>
                {p.hint}
              </span>
            </button>
          ))}
        </div>
        <input
          id="wt"
          type="number"
          inputMode="decimal"
          min={0.1}
          max={200}
          step={0.1}
          className={fieldClass}
          placeholder="Or type the weight in kg"
          value={weightKg}
          onChange={(e) => onWeight(e.target.value)}
        />
        <p className="mt-1.5 text-xs text-ink-muted">
          An estimate is fine — the courier weighs the parcel at their hub and that is what counts. Guessing a
          little high is safer than low.
        </p>
      </div>

      <div>
        <span className={labelClass}>Who pays for delivery?</span>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => onPaidBy('BUYER')}
            className={cn(
              'flex flex-col gap-1 rounded-2xl border-2 p-3.5 text-left transition-colors',
              paidBy === 'BUYER' ? 'border-violet-900 bg-violet-900/5' : 'border-gray-200 hover:border-violet-900/40',
            )}
          >
            <span className="flex items-center gap-2 text-sm font-bold text-ink">
              <Truck className="h-4 w-4 text-violet-900" />
              The buyer pays
              {paidBy === 'BUYER' && <Check className="ml-auto h-4 w-4 text-violet-900" />}
            </span>
            <span className="text-xs text-ink-muted">
              Delivery is added at checkout. You keep the full {formatPrice(net)}.
            </span>
          </button>

          <button
            type="button"
            disabled={!affordable}
            onClick={() => affordable && onPaidBy('SELLER')}
            className={cn(
              'flex flex-col gap-1 rounded-2xl border-2 p-3.5 text-left transition-colors',
              paidBy === 'SELLER' ? 'border-sun-600 bg-violet-50' : 'border-gray-200 hover:border-sun-600/50',
              !affordable && 'cursor-not-allowed opacity-55 hover:border-gray-200',
            )}
          >
            <span className="flex items-center gap-2 text-sm font-bold text-ink">
              <Wallet className="h-4 w-4 text-violet-600" />
              I&apos;ll pay it
              {paidBy === 'SELLER' && <Check className="ml-auto h-4 w-4 text-violet-600" />}
            </span>
            <span className="text-xs text-ink-muted">
              {affordable ? (
                <>
                  Your listing shows <b className="text-violet-800">Free delivery</b>, which sells faster. Around{' '}
                  {formatPrice(typical)} comes out of your earnings.
                </>
              ) : (
                <>
                  Needs a price of about {formatPrice(typical * 2)} or more — below that, delivery would eat most
                  of what you make.
                </>
              )}
            </span>
          </button>
        </div>

        {paidBy === 'SELLER' && (
          <p className="mt-2 rounded-xl bg-violet-50 px-3 py-2 text-xs text-violet-800">
            The exact charge depends on where the buyer is and what the parcel weighs, so it will not be exactly{' '}
            {formatPrice(typical)}. It is taken from your earnings for this sale and never leaves you owing
            anything.
          </p>
        )}
      </div>
    </div>
  )
}

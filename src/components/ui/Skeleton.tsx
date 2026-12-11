import { cn } from '@/lib/utils';

/** Shimmering placeholder block. Use instead of spinners for content that has a known shape. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('skeleton rounded-lg', className)} />;
}

/** Shaped to the grid product card, so nothing jumps when the real cards arrive. */
export function ProductCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-black/5 bg-paper" aria-hidden>
      <Skeleton className="aspect-[4/5] w-full rounded-none" />
      <div className="space-y-2 p-3">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-3.5 w-11/12" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="mt-1 h-9 w-full rounded-xl" />
      </div>
    </div>
  );
}

export function ProductGridSkeleton({ count = 10, className }: { count?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading listings" className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5', className)}>
      {Array.from({ length: count }).map((_, i) => <ProductCardSkeleton key={i} />)}
    </div>
  );
}

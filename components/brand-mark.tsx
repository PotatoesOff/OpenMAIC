'use client';

import { GraduationCap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEFAULT_BRAND } from '@/lib/brand/brand-config';
import { useBrand } from '@/lib/brand/brand-context';

/**
 * The product's mark in the redesign: an ink square with the cap icon and the
 * product name, in place of the colored horizontal logo. A brand with its own
 * assets keeps them: its logo when that carries the name, or else its mark
 * with the name beside it.
 */
export function BrandMark({ className }: { readonly className?: string }) {
  const brand = useBrand();
  const ownAssets =
    brand.logoSrc !== DEFAULT_BRAND.logoSrc || brand.markSrc !== DEFAULT_BRAND.markSrc;
  if (ownAssets && brand.logoHasWordmark) {
    return (
      <img src={brand.logoSrc} alt={brand.productName} className={cn('h-6 w-auto', className)} />
    );
  }
  return (
    <span
      role="img"
      aria-label={brand.productName}
      data-testid="brand-mark"
      className={cn('inline-flex items-center gap-2', className)}
    >
      {ownAssets ? (
        <img src={brand.markSrc} alt="" className="size-[22px] rounded" />
      ) : (
        <span className="flex size-[22px] items-center justify-center rounded bg-primary text-primary-foreground">
          <GraduationCap className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </span>
      )}
      <span aria-hidden="true" className="text-sm font-semibold text-n-ink">
        {brand.productName}
      </span>
    </span>
  );
}

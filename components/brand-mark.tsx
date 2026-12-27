'use client';

import { GraduationCap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEFAULT_BRAND } from '@/lib/brand/brand-config';
import { useBrand } from '@/lib/brand/brand-context';

/**
 * The product's mark in the redesign: an ink square with the cap icon and the
 * product name, in place of the colored horizontal logo. A brand that sets its
 * own logo keeps it.
 */
export function BrandMark({ className }: { readonly className?: string }) {
  const brand = useBrand();
  if (brand.logoSrc !== DEFAULT_BRAND.logoSrc) {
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
      <span className="flex size-[22px] items-center justify-center rounded bg-primary text-primary-foreground">
        <GraduationCap className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <span aria-hidden="true" className="text-sm font-semibold text-n-ink">
        {brand.productName}
      </span>
    </span>
  );
}

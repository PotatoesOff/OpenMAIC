'use client';

/*
 * Adapted from AI Elements (https://github.com/vercel/ai-elements,
 * packages/elements/src/shimmer.tsx at 3f8282d), Apache License 2.0,
 * Copyright 2023 Vercel, Inc.
 *
 * Changes: the shimmer runs over the ink color instead of muted-foreground, and
 * `as` takes one of a few elements made up front.
 */

import { motion } from 'motion/react';
import type { CSSProperties } from 'react';
import { memo, useMemo } from 'react';
import { cn } from '@/lib/utils';

/** The elements a shimmer can be, made once (a component made in render resets its state). */
const MOTION_ELEMENTS = {
  p: motion.p,
  span: motion.span,
  div: motion.div,
  h2: motion.h2,
  h3: motion.h3,
} as const;

export interface TextShimmerProps {
  children: string;
  as?: keyof typeof MOTION_ELEMENTS;
  className?: string;
  duration?: number;
  spread?: number;
}

const ShimmerComponent = ({
  children,
  as = 'p',
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) => {
  const dynamicSpread = useMemo(() => (children?.length ?? 0) * spread, [children, spread]);

  const MotionComponent = MOTION_ELEMENTS[as];
  return (
    <MotionComponent
      animate={{ backgroundPosition: '0% center' }}
      className={cn(
        'relative inline-block bg-[length:250%_100%,auto] bg-clip-text text-transparent',
        '[--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--color-background),#0000_calc(50%+var(--spread)))] [background-repeat:no-repeat,padding-box]',
        className,
      )}
      initial={{ backgroundPosition: '100% center' }}
      style={
        {
          '--spread': `${dynamicSpread}px`,
          backgroundImage: 'var(--bg), linear-gradient(var(--color-n-ink), var(--color-n-ink))',
        } as CSSProperties
      }
      transition={{ duration, ease: 'linear', repeat: Number.POSITIVE_INFINITY }}
    >
      {children}
    </MotionComponent>
  );
};

export const Shimmer = memo(ShimmerComponent);

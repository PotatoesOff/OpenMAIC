'use client';

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useReducedMotion } from 'motion/react';
import { ChevronRight, PanelLeftClose } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useIsDesktop } from '@/lib/brand/brand-context';
import { BrandMark } from '@/components/brand-mark';
import { useI18n } from '@/lib/hooks/use-i18n';
import { useSettingsStore } from '@/lib/store/settings';
import { useInWorkbenchPanel } from '@/lib/workbench/panel-context';

const MIN_WIDTH = 170;
const MAX_WIDTH = 400;

/** Collapsed with no other way back: just wide enough to hold the expand chevron. */
const HANDLE_WIDTH = 16;

/** A key pressed here is text being typed, not a shortcut. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('[contenteditable="true"]')) return true;
  return (
    target.closest(
      ['input', 'textarea', 'select', '[role="slider"]', 'input[type="range"]'].join(', '),
    ) !== null
  );
}

interface PageRailProps {
  readonly collapsed: boolean;
  readonly onCollapseChange: (collapsed: boolean) => void;
  /**
   * Collapsed, the list is reopened from the control bar under the canvas and takes
   * no width. A surface with no such bar keeps a slim handle instead.
   */
  readonly keepHandle?: boolean;
  readonly testId?: string;
  /** The page list. Stays mounted while collapsed, so it keeps its scroll. */
  readonly children: ReactNode;
}

/**
 * The classroom's page list frame, shared by Learn and Edit: its width, how it
 * collapses and resizes, and its header. What each mode lists inside it is its own.
 */
export function PageRail({
  collapsed,
  onCollapseChange,
  keepHandle = false,
  testId,
  children,
}: PageRailProps) {
  const { t } = useI18n();
  const router = useRouter();
  const isDesktop = useIsDesktop();
  const inWorkbenchPanel = useInWorkbenchPanel();
  const prefersReducedMotion = useReducedMotion();
  const width = useSettingsStore((s) => s.sidebarWidth);
  const setWidth = useSettingsStore((s) => s.setSidebarWidth);

  // During a drag the width is written straight to the element and committed on
  // release, so the edge stays on the cursor without a render per move. Pointer
  // capture delivers the release even if the cursor has left the window.
  const railRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startWidth: number;
    lastWidth: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleResizeStart = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: width,
      lastWidth: width,
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    setDragging(true);
  };

  const handleResizeMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastWidth = Math.min(
      MAX_WIDTH,
      Math.max(MIN_WIDTH, drag.startWidth + e.clientX - drag.startX),
    );
    if (railRef.current) railRef.current.style.width = `${drag.lastWidth}px`;
  };

  const handleResizeEnd = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    setWidth(drag.lastWidth);
    dragRef.current = null;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    setDragging(false);
  };

  useEffect(
    () => () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    },
    [],
  );

  // `S` folds the list. It reads the rendered state rather than the store, so a
  // second classroom still mounted (a keep-alive tab) sets the same value instead
  // of toggling it back.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 's' && event.key !== 'S') return;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTextEntryTarget(event.target) || isTextEntryTarget(document.activeElement)) return;
      event.preventDefault();
      onCollapseChange(!collapsed);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [collapsed, onCollapseChange]);

  const collapsedWidth = keepHandle ? HANDLE_WIDTH : 0;

  return (
    <aside
      ref={railRef}
      data-testid={testId}
      data-collapsed={collapsed}
      style={{
        width: collapsed ? collapsedWidth : width,
        transition: dragging || prefersReducedMotion ? 'none' : 'width 0.3s ease',
      }}
      className="relative z-20 flex h-full shrink-0 flex-col border-r border-n-line bg-n-side"
    >
      {collapsed ? null : (
        <div
          data-testid="page-rail-resize"
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          className="group absolute right-0 top-0 bottom-0 z-50 w-1.5 cursor-col-resize touch-none transition-colors hover:bg-n-blue/20 active:bg-n-blue/30"
        >
          <div className="absolute right-0.5 top-1/2 h-8 w-0.5 -translate-y-1/2 rounded-full bg-n-line transition-colors group-hover:bg-n-blue" />
        </div>
      )}

      {collapsed && keepHandle ? (
        <button
          type="button"
          data-testid="page-rail-expand"
          onClick={() => onCollapseChange(false)}
          aria-label={t('edit.nav.expand')}
          title={t('edit.nav.expand')}
          className="absolute inset-0 z-10 flex items-center justify-center text-n-ink-2 transition-colors hover:bg-n-hover hover:text-n-ink focus-visible:bg-n-hover focus-visible:outline-none"
        >
          <ChevronRight className="h-3 w-3" aria-hidden="true" />
        </button>
      ) : null}

      <div className={cn('flex h-full w-full flex-col overflow-hidden', collapsed && 'hidden')}>
        {/* Hosted in the workbench, the shell already shows the brand, so the header
            holds only the collapse button and is no taller than it. */}
        <div
          className={cn(
            'relative mb-1 flex shrink-0 items-center px-3',
            inWorkbenchPanel ? 'mt-2 h-7' : 'mt-3 h-10',
          )}
        >
          {/* The Electron title bar shows the brand on a desktop build. */}
          {inWorkbenchPanel || isDesktop ? null : (
            <button
              type="button"
              onClick={() => router.push('/')}
              title={t('generation.backToHome')}
              className="-mx-1.5 -my-1 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-n-hover"
            >
              <BrandMark />
            </button>
          )}
          <button
            type="button"
            data-testid="page-rail-collapse"
            onClick={() => onCollapseChange(true)}
            aria-label={t('edit.nav.collapse')}
            title={t('edit.nav.collapse')}
            className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-md text-n-ink-2 transition-colors hover:bg-n-hover hover:text-n-ink"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </aside>
  );
}

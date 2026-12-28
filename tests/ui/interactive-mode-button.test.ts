import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InteractiveModeButton } from '@/components/generation/interactive-mode-button';

function renderButton(
  pressed: boolean,
  extraProps: Partial<ComponentProps<typeof InteractiveModeButton>> = {},
) {
  return renderToStaticMarkup(
    createElement(InteractiveModeButton, {
      pressed,
      label: 'Interactive Mode',
      onPressedChange: () => undefined,
      ...extraProps,
    }),
  );
}

describe('InteractiveModeButton markup contract', () => {
  it('emits explicit selected-state visual and semantic tokens', () => {
    const html = renderButton(true);

    expect(html).toContain('aria-pressed="true"');
    // Interactive work is purple in the redesign's colors.
    expect(html).toContain('bg-n-purple-bg text-n-ink');
    expect(html).toContain('lucide-check');
  });

  it('emits a distinct unselected-state token set', () => {
    const html = renderButton(false);

    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('bg-transparent text-n-ink-2');
    expect(html).toContain('lucide-flask-conical');
    expect(html).not.toContain('bg-n-purple-bg');
  });

  it('forwards wrapper-injected attributes and classes to the DOM button', () => {
    const html = renderButton(false, {
      'aria-describedby': 'interactive-mode-hint',
      'data-state': 'closed',
      className: 'tooltip-trigger-class',
      title: 'Interactive mode hint',
    });

    expect(html).toContain('aria-describedby="interactive-mode-hint"');
    expect(html).toContain('data-state="closed"');
    expect(html).toContain('tooltip-trigger-class');
    expect(html).toContain('title="Interactive mode hint"');
  });

  it('has no breathing or spinning animation in either state', () => {
    for (const html of [renderButton(true), renderButton(false)]) {
      expect(html).not.toContain('animate-');
      expect(html).not.toContain('spin_3s_linear_infinite');
    }
  });
});

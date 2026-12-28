import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';

import {
  comparisonSlideSvg,
  limitPanelSvg,
  SLIDE_THEMES,
  approachPoints,
  limitExplorer,
  limitReadout,
  limitSvg,
  sampleCurve,
} from '../../public/vendor/interactive/mathkit@0.1.0/mathkit.js';
import { postProcessInteractiveHtml } from '@openmaic/generation';

const hole = {
  id: 'hole',
  label: 'Hole',
  formula: 'f(x) = (x² − 1) / (x − 1)',
  f: (x: number) => (x === 1 ? NaN : (x * x - 1) / (x - 1)),
  dots: [{ x: 1, y: 2, open: true }],
  conclusion: 'The limit is 2.',
};
const jump = {
  id: 'jump',
  label: 'Jump',
  formula: 'piecewise',
  f: (x: number) => (x < 1 ? 0.5 * x + 0.5 : 0.5 * x + 2.5),
  conclusion: 'No limit.',
};
const blowup = {
  id: 'blowup',
  label: 'Blow-up',
  formula: '0.25 / (x − 1)²',
  f: (x: number) => 0.25 / ((x - 1) * (x - 1)),
  conclusion: 'Infinite.',
};
const window = { xRange: [-1, 3] as [number, number], yRange: [0, 4] as [number, number] };

describe('mathkit limit explorer', () => {
  it('moves both points toward a as the slider goes up', () => {
    expect(approachPoints(1, 0, [-1, 3])).toEqual({ left: -1, right: 3 });
    const close = approachPoints(1, 0.99, [-1, 3]);
    expect(close.left).toBeCloseTo(0.98, 5);
    expect(close.right).toBeCloseTo(1.02, 5);
  });

  it('reads both sides of the hole approaching 2', () => {
    const r = limitReadout(hole, 1, 0.99, window.xRange);
    expect(r.left.y).toBeCloseTo(1.98, 2);
    expect(r.right.y).toBeCloseTo(2.02, 2);
  });

  it('breaks the curve at a jump and at a blow-up instead of drawing a vertical stroke', () => {
    const scale = { x0: -1, x1: 3, y0: 0, y1: 4 };
    expect(sampleCurve(jump.f, scale, { breakAt: [1] })).toHaveLength(2);
    expect(sampleCurve(blowup.f, scale, { breakAt: [1] }).length).toBeGreaterThanOrEqual(2);
    expect(sampleCurve((x: number) => 0.5 * x + 1, scale)).toHaveLength(1);
  });

  it('draws the curve, the hole and both moving points', () => {
    const svg = limitSvg(hole, { a: 1, t: 0.5, ...window });
    expect(svg).toMatch(/^<svg /);
    expect(svg.match(/<path /g)).toHaveLength(2); // the line, broken at the hole
    expect(svg).toContain('fill="none" stroke="#8b7cf6" stroke-width="2"'); // the open dot
    expect(svg.match(/<circle /g)).toHaveLength(3); // the hole and two points
  });

  it('mounts, switches case and answers the teacher setting its state', () => {
    const { document } = parseHTML('<html><head></head><body><div id="app"></div></body></html>');
    const root = document.getElementById('app')!;
    const widget = limitExplorer(root, { a: 1, ...window, cases: [hole, jump, blowup] });
    expect(root.querySelectorAll('.mk-tab')).toHaveLength(3);
    expect(root.querySelector('.mk-conclusion')!.textContent).toBe('');

    widget.set({ caseId: 'jump', t: 0.95 });
    expect(widget.state()).toEqual({ caseId: 'jump', t: 0.95 });
    expect(root.querySelector('.mk-formula')!.textContent).toBe('piecewise');
    expect(root.querySelector('[data-side=left-y]')!.textContent).toMatch(/^f\(x\) = 0\.9/);
    expect(root.querySelector('[data-side=right-y]')!.textContent).toMatch(/^f\(x\) = 3\.0/);
    expect(root.querySelector('.mk-conclusion')!.textContent).toBe('No limit.');
  });

  it('keeps the example scene intact through the interactive post-processor', async () => {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(
      'public/vendor/interactive/mathkit@0.1.0/examples/limits.html',
      'utf8',
    );
    const processed = postProcessInteractiveHtml(html);
    expect(processed).toContain('id="widget-config"');
    expect(processed).toContain('limitExplorer');
  });
});

describe('mathkit slide parts', () => {
  it('draws a three-panel comparison slide with both themes', () => {
    for (const theme of Object.values(SLIDE_THEMES)) {
      const panel = limitPanelSvg(
        { f: (x: number) => (x * x - 1) / (x - 1), marks: [{ y: 2, open: true, side: 'right' }] },
        { a: 1, xRange: [0, 2], yRange: [0, 4], theme, animate: true },
      );
      expect(panel).toContain('animateMotion');
      expect(panel).toContain('f = 1.999');
      const slide = comparisonSlideSvg({
        title: 'A limit',
        subtitle: 'From the {left:left} and the {right:right}',
        theme,
        panels: [{ figure: panel, heading: 'Hole', formula: 'f(x)', text: 'Both sides reach 2.' }],
      });
      expect(slide).toContain(`fill="${theme.left}" font-weight="700">left`);
      expect(slide).toContain('<g transform=');
      expect(slide).not.toContain('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300');
    }
  });
});

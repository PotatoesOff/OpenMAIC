import { describe, expect, it } from 'vitest';
import {
  checkLayoutSpec,
  compileFormula,
  formulaError,
  generateLayoutSlide,
  SLIDE_THEMES,
  type LayoutSpec,
} from '@openmaic/generation';

const theme = SLIDE_THEMES.dark;

const limitsSlide: LayoutSpec = {
  layout: 'comparison',
  title: 'A limit is the height both sides head toward',
  subtitle:
    'Walk toward x = 1 from the {left:left} and from the {right:right}. Do the two heights agree?',
  panels: [
    {
      heading: 'Hole: the limit is 2',
      formula: 'f(x) = \\frac{x^2 - 1}{x - 1}',
      text: 'Both sides reach for 2, even though f(1) is undefined.',
      figure: {
        kind: 'limit',
        f: '(x^2 - 1)/(x - 1)',
        a: 1,
        marks: [{ y: 2, open: true, side: 'both', label: 'height 2' }],
      },
    },
    {
      heading: 'Jump: no limit',
      formula: '\\text{left} \\to 1,\\ \\text{right} \\to 3',
      text: 'The sides disagree, so no single height wins.',
      figure: {
        kind: 'limit',
        f: 'x < 1 ? x/2 + 1/2 : x/2 + 5/2',
        a: 1,
        marks: [
          { y: 1, side: 'left', label: 'height 1' },
          { y: 3, side: 'right', label: 'height 3' },
        ],
      },
    },
    {
      heading: 'Blow-up: no finite limit',
      formula: 'f(x) = \\frac{0.25}{(x - 1)^2}',
      text: 'Both sides climb without end, so we write infinity.',
      figure: { kind: 'limit', f: '0.25/(x - 1)^2', a: 1, yRange: [0, 4.2] },
    },
  ],
};

describe('formula reader', () => {
  it('reads ordinary math, piecewise rules and implicit products', () => {
    expect(compileFormula('(x^2 - 1)/(x - 1)')(0.999)).toBeCloseTo(1.999, 6);
    expect(compileFormula('(x^2 - 1)/(x - 1)')(1)).toBeNaN();
    expect(compileFormula('x < 1 ? x/2 + 1/2 : x/2 + 5/2')(1.5)).toBe(3.25);
    expect(compileFormula('2x + 3sin(pi x)')(0.5)).toBeCloseTo(4);
    expect(compileFormula('|x - 2|')(0)).toBe(2);
    expect(compileFormula('x^(1/3)')(-8)).toBeCloseTo(-2);
    expect(compileFormula('-x^2')(3)).toBe(-9);
    expect(compileFormula('e^x')(0)).toBe(1);
  });

  it('refuses anything that is not math of x', () => {
    for (const bad of [
      'process.exit()',
      'constructor',
      'f(x)',
      'x +',
      '',
      'x'.repeat(400),
      'this',
      'globalThis',
    ]) {
      expect(formulaError(bad)).not.toBeNull();
    }
    expect(
      formulaError(
        '(((((((((((((((((((((((((((((((((((((((((((x)))))))))))))))))))))))))))))))))))))))))))',
      ),
    ).toMatch(/deeply/);
  });
});

describe('layout check', () => {
  it('lays out the limits slide with no problems, in both themes', () => {
    for (const t of Object.values(SLIDE_THEMES)) {
      const { problems, compiled } = checkLayoutSpec(limitsSlide, t);
      expect(problems).toEqual([]);
      const els = compiled!.elements;
      expect(els.filter((e) => e.type === 'latex')).toHaveLength(3);
      // Six sides (two per panel, the jump's sides are separate runs), each with an arrow.
      expect(els.filter((e) => e.type === 'line' && e.points[1] === 'arrow')).toHaveLength(6);
      expect(
        els.find((e) => e.type === 'text' && e.content.includes('f(0.999) = 1.999')),
      ).toBeTruthy();
      expect(
        els.find((e) => e.type === 'text' && e.content.includes('f(1.001) = 2.001')),
      ).toBeTruthy();
      for (const e of els) {
        expect(e.left).toBeGreaterThanOrEqual(0);
        if (e.type !== 'line') expect(e.left + e.width).toBeLessThanOrEqual(1001);
      }
      expect(compiled!.background).toEqual({ type: 'solid', color: t.background });
    }
  });

  it('names what to fix in words', () => {
    const tooLong: LayoutSpec = {
      ...limitsSlide,
      panels: limitsSlide.panels.map((p) => ({ ...p, text: `${p.text} `.repeat(6) })),
    };
    expect(checkLayoutSpec(tooLong, theme).problems.join('\n')).toMatch(
      /panel 1 text takes \d+ lines but has room for 3/,
    );

    const badFigure = {
      ...limitsSlide,
      panels: [
        { heading: 'A', figure: { kind: 'limit', f: 'alert(1)', a: 1 } },
        { heading: 'B', text: 'b' },
      ],
    };
    expect(checkLayoutSpec(badFigure, theme).problems.join('\n')).toMatch(
      /panel 1 figure: Unknown name "alert"/,
    );

    expect(checkLayoutSpec({ layout: 'poster', title: 'x' }, theme).problems[0]).toMatch(
      /must be one of/,
    );
    const latexInText = {
      layout: 'key-points',
      title: 'T',
      points: [
        { heading: 'a', text: 'see \\frac{1}{2}' },
        { heading: 'b', text: 'ok' },
      ],
    };
    expect(checkLayoutSpec(latexInText, theme).problems.join('\n')).toMatch(/LaTeX in plain text/);
    const badLatex = {
      layout: 'definition',
      title: 'T',
      term: 'Slope',
      definition: 'Rise over run.',
      formula: '\\frac{1}{',
    };
    expect(checkLayoutSpec(badLatex, theme).problems.join('\n')).toMatch(/not valid LaTeX/);
  });

  it('works for subjects without math', () => {
    const history: LayoutSpec = {
      layout: 'comparison',
      title: 'Two empires, two ways to hold land',
      subtitle: 'Compare how {left:Rome} and {right:the Mongols} kept control.',
      panels: [
        {
          heading: '{left:Rome}: roads and cities',
          text: 'Rome built roads, towns and law so conquered people slowly became Roman.',
        },
        {
          heading: '{right:Mongols}: speed and tribute',
          text: 'The Mongols moved fast, took tribute and left local rulers in place.',
        },
      ],
      takeaway: 'Rome changed the people it ruled; the Mongols mostly ruled from outside.',
    };
    const { problems, compiled } = checkLayoutSpec(history, theme);
    expect(problems).toEqual([]);
    expect(compiled!.elements.filter((e) => e.type === 'shape')).toHaveLength(2);
    for (const layout of [
      {
        layout: 'key-points',
        title: 'Why cells divide',
        points: [
          { heading: 'Growth', text: 'A body grows by adding cells.' },
          { heading: 'Repair', text: 'Wounds heal with new cells.' },
          { heading: 'Renewal', text: 'Skin and blood replace old cells.' },
        ],
      },
      {
        layout: 'steps',
        title: 'Solve 2x + 3 = 11',
        steps: [
          { text: 'Take 3 from both sides.', formula: '2x = 8' },
          { text: 'Divide both sides by 2.', formula: 'x = 4' },
        ],
        figure: {
          kind: 'plot',
          curves: [{ f: '2x + 3', label: 'y = 2x + 3' }],
          xRange: [-1, 6],
          points: [{ x: 4, label: '(4, 11)' }],
        },
      },
      {
        layout: 'definition',
        title: 'The derivative is a slope',
        term: 'Derivative',
        definition: 'How fast f changes at one point: the slope of the tangent line there.',
        formula: "f'(a) = \\lim_{h \\to 0} \\frac{f(a+h) - f(a)}{h}",
        example: 'For f(x) = x², the slope at x = 3 is 6.',
        figure: {
          kind: 'plot',
          curves: [{ f: 'x^2' }, { f: '6x - 9' }],
          xRange: [0, 5],
          points: [{ x: 3 }],
        },
      },
      {
        layout: 'figure-focus',
        title: 'sin(x)/x heads to 1 at 0',
        figure: {
          kind: 'limit',
          f: 'sin(x)/x',
          a: 0,
          xRange: [-6, 6],
          marks: [{ y: 1, open: true, side: 'both', label: 'height 1' }],
        },
        points: [
          { heading: 'Undefined at 0', text: 'Dividing by zero gives no value at x = 0.' },
          {
            heading: 'But it settles',
            text: 'Close to 0 from both sides, the values crowd around 1.',
          },
        ],
      },
    ]) {
      expect(checkLayoutSpec(layout, theme).problems).toEqual([]);
    }
  });
});

describe('generateLayoutSlide', () => {
  const outline = {
    id: 's1',
    type: 'slide',
    title: 'Limits',
    description: 'What a limit is',
    keyPoints: ['hole', 'jump', 'blow-up'],
    order: 1,
  } as never;

  it('returns the slide, with KaTeX HTML and the notes as the remark', async () => {
    const calls: string[] = [];
    const slide = await generateLayoutSlide(outline, async (_s, user) => {
      calls.push(user);
      return JSON.stringify({ ...limitsSlide, notes: 'Start with the hole.' });
    });
    expect(calls).toHaveLength(1);
    expect(slide!.remark).toBe('Start with the hole.');
    const formula = slide!.elements.find((e) => e.type === 'latex');
    expect(formula && formula.type === 'latex' && formula.html).toContain('katex');
  });

  it('asks once to fix problems, then gives up so the caller can fall back', async () => {
    const replies = [
      JSON.stringify({ layout: 'comparison', title: 'x', panels: [] }),
      JSON.stringify(limitsSlide),
    ];
    const users: string[] = [];
    const slide = await generateLayoutSlide(outline, async (_s, user) => {
      users.push(user);
      return replies.shift()!;
    });
    expect(slide).not.toBeNull();
    expect(users[1]).toMatch(/Fix these problems[\s\S]*"panels" must hold 2 to 4 items/);

    const never = await generateLayoutSlide(outline, async () => 'not json at all');
    expect(never).toBeNull();
  });
});

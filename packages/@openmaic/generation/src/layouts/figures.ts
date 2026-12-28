/**
 * Math figures drawn from editable slide elements. A scene describes a figure
 * as data (a formula, a point, a few marks) and the code works out every
 * coordinate and every number shown, so a figure can't show a wrong value.
 *
 * Kinds:
 * - `limit`: one side of x = a in the left color and the other in the right
 *   color, an arrow on each walking toward a, where each side heads (an open
 *   or closed dot with a label), and f read just beside a from both sides.
 * - `plot`: one to three curves on axes, with optional marked points.
 */
import type { PPTElement } from '@openmaic/dsl';
import { compileFormula, formulaError } from './expr.js';
import { curve, dot, line, round, text, textWidth, type Box } from './elements.js';
import type { SlideTheme } from './theme.js';

export interface LimitMark {
  /** The height the mark sits at. */
  y: number;
  /** An open dot shows a value the function doesn't take. */
  open?: boolean;
  /** Whose color the mark takes. Default: right when open, else the side given. */
  side?: 'left' | 'right' | 'both';
  label?: string;
}

export interface LimitFigure {
  kind: 'limit';
  /** f as a formula of x, such as `(x^2 - 1)/(x - 1)`. */
  f: string;
  a: number;
  xRange?: [number, number];
  yRange?: [number, number];
  marks?: LimitMark[];
  /** Show f just beside a from each side. Default true. */
  readouts?: boolean;
}

export interface PlotPoint {
  x: number;
  /** Taken from the first curve when left out. */
  y?: number;
  open?: boolean;
  label?: string;
}

export interface PlotFigure {
  kind: 'plot';
  curves: Array<{ f: string; label?: string }>;
  xRange: [number, number];
  yRange?: [number, number];
  points?: PlotPoint[];
}

export type Figure = LimitFigure | PlotFigure;

export const FIGURE_KINDS = ['limit', 'plot'] as const;

const NEAR = 0.001;
const SAMPLES = 220;

function isRange(r: unknown): r is [number, number] {
  return (
    Array.isArray(r) &&
    r.length === 2 &&
    r.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
    r[0] < r[1]
  );
}

/** Heights a curve reaches, robust to blow-ups: the 5th to 95th percentile. */
function autoYRange(
  fs: Array<(x: number) => number>,
  xRange: [number, number],
  extra: number[],
): [number, number] {
  const ys: number[] = [...extra];
  for (const f of fs) {
    for (let i = 0; i <= SAMPLES; i += 1) {
      const y = f(xRange[0] + ((xRange[1] - xRange[0]) * i) / SAMPLES);
      if (Number.isFinite(y)) ys.push(y);
    }
  }
  if (ys.length === 0) return [-1, 1];
  ys.sort((a, b) => a - b);
  const lo = Math.min(ys[Math.floor(ys.length * 0.05)], ...extra, 0);
  const hi = Math.max(ys[Math.floor(ys.length * 0.95)], ...extra);
  const span = hi - lo || 1;
  return [round(lo - span * 0.12, 3), round(hi + span * 0.25, 3)];
}

function scale(box: Box, xRange: [number, number], yRange: [number, number], bottomPad: number) {
  const plotBottom = box.top + box.height - bottomPad;
  const sx = (x: number) => box.left + ((x - xRange[0]) / (xRange[1] - xRange[0])) * box.width;
  const sy = (y: number) =>
    plotBottom - ((y - yRange[0]) / (yRange[1] - yRange[0])) * (plotBottom - box.top);
  return { sx, sy, plotBottom };
}

/**
 * The visible runs of a curve between x0 and x1, in slide coordinates: a run
 * breaks where f is undefined or jumps, and is clipped to the plot's top and
 * bottom so a blow-up leaves through the edge.
 */
function runs(
  f: (x: number) => number,
  x0: number,
  x1: number,
  map: { sx: (x: number) => number; sy: (y: number) => number; top: number; bottom: number },
  yRange: [number, number],
): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [];
  const jump = (yRange[1] - yRange[0]) * 0.6;
  let prev: number | null = null;
  for (let i = 0; i <= SAMPLES; i += 1) {
    const x = x0 + ((x1 - x0) * i) / SAMPLES;
    const y = f(x);
    const broken = !Number.isFinite(y) || (prev !== null && Math.abs(y - prev) > jump);
    if (broken) {
      if (current.length > 1) out.push(current);
      current = [];
      prev = Number.isFinite(y) ? y : null;
      if (!Number.isFinite(y)) continue;
    }
    prev = y;
    const py = map.sy(y);
    if (py < map.top - 1 || py > map.bottom + 1) {
      // Leaving the plot: end the run at the edge.
      if (current.length > 0) {
        current.push([round(map.sx(x), 2), py < map.top ? map.top : map.bottom]);
        out.push(current);
        current = [];
      }
      continue;
    }
    if (current.length === 0 && i > 0) {
      // Entering the plot from an edge.
      const before = f(x - (x1 - x0) / SAMPLES);
      if (Number.isFinite(before)) {
        const pb = map.sy(before);
        if (pb < map.top) current.push([round(map.sx(x), 2), map.top]);
        else if (pb > map.bottom) current.push([round(map.sx(x), 2), map.bottom]);
      }
    }
    current.push([round(map.sx(x), 2), round(py, 2)]);
  }
  if (current.length > 1) out.push(current);
  return out;
}

/** A short arrow along a run, at about `at` of its length, pointing along it. */
function arrowOn(
  run: Array<[number, number]>,
  at: number,
  color: string,
  name: string,
): PPTElement | null {
  if (run.length < 2) return null;
  const lengths = [0];
  for (let k = 1; k < run.length; k += 1) {
    lengths.push(lengths[k - 1] + Math.hypot(run[k][0] - run[k - 1][0], run[k][1] - run[k - 1][1]));
  }
  const total = lengths.at(-1)!;
  if (total < 30) return null;
  const tipAt = total * at;
  const tailAt = tipAt - 14;
  const pointAt = (d: number): [number, number] => {
    const k = Math.max(
      1,
      lengths.findIndex((l) => l >= d),
    );
    const t = (d - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1);
    return [
      run[k - 1][0] + t * (run[k][0] - run[k - 1][0]),
      run[k - 1][1] + t * (run[k][1] - run[k - 1][1]),
    ];
  };
  return line(pointAt(tailAt), pointAt(tipAt), { color, width: 3, arrow: true, name });
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Keeps track of what a figure has drawn, so labels go where nothing is. */
class Occupied {
  private readonly points: Array<[number, number]> = [];
  private readonly rects: Rect[] = [];
  addRun(run: Array<[number, number]>) {
    this.points.push(...run);
  }
  addRect(r: Rect) {
    this.rects.push(r);
  }
  removeRect(r: Rect) {
    const i = this.rects.indexOf(r);
    if (i >= 0) this.rects.splice(i, 1);
  }
  hits(r: Rect, margin = 4): boolean {
    const l = r.left - margin,
      t = r.top - margin,
      rr = r.left + r.width + margin,
      b = r.top + r.height + margin;
    if (this.points.some(([x, y]) => x >= l && x <= rr && y >= t && y <= b)) return true;
    return this.rects.some(
      (o) => o.left < rr && o.left + o.width > l && o.top < b && o.top + o.height > t,
    );
  }
  /** The first candidate that is free and inside the box, else the first inside, else the first. */
  pick(candidates: Rect[], box: Box): Rect {
    const inside = candidates.filter(
      (c) =>
        c.left >= box.left - 2 &&
        c.top >= box.top - 2 &&
        c.left + c.width <= box.left + box.width + 2 &&
        c.top + c.height <= box.top + box.height + 2,
    );
    const chosen = inside.find((c) => !this.hits(c)) ?? inside[0] ?? candidates[0];
    this.addRect(chosen);
    return chosen;
  }
}

const fmt = (v: number) => {
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString('en-US');
  const r = round(v, 3);
  return Object.is(r, -0) ? '0' : String(r);
};

/** Problems with a figure's data, in words the model can act on. */
export function figureProblems(figure: unknown): string[] {
  const problems: string[] = [];
  const fig = figure as Partial<Figure> | null;
  if (!fig || typeof fig !== 'object') return ['figure must be an object'];
  if (fig.kind === 'limit') {
    if (typeof fig.f !== 'string') problems.push('limit figure needs "f", a formula of x');
    else {
      const err = formulaError(fig.f);
      if (err) problems.push(err);
    }
    if (typeof fig.a !== 'number' || !Number.isFinite(fig.a))
      problems.push('limit figure needs a number "a"');
    if (fig.xRange !== undefined && !isRange(fig.xRange))
      problems.push('xRange must be [low, high]');
    if (fig.yRange !== undefined && !isRange(fig.yRange))
      problems.push('yRange must be [low, high]');
    if (problems.length === 0 && typeof fig.f === 'string' && typeof fig.a === 'number') {
      const f = compileFormula(fig.f);
      const a = fig.a;
      const [x0, x1] = fig.xRange ?? [a - 1, a + 1];
      if (!(x0 < a && a < x1)) problems.push('xRange must contain a');
      const sampled = [0.25, 0.5, 0.75].flatMap((t) => [f(a - t * (a - x0)), f(a + t * (x1 - a))]);
      if (sampled.every((y) => !Number.isFinite(y))) problems.push('f is undefined around a');
    }
    for (const mark of fig.marks ?? []) {
      if (typeof mark?.y !== 'number' || !Number.isFinite(mark.y))
        problems.push('each mark needs a number "y"');
    }
  } else if (fig.kind === 'plot') {
    if (!Array.isArray(fig.curves) || fig.curves.length === 0 || fig.curves.length > 3) {
      problems.push('plot figure needs 1 to 3 curves');
    } else {
      for (const c of fig.curves) {
        const err = typeof c?.f === 'string' ? formulaError(c.f) : 'each curve needs "f"';
        if (err) problems.push(err);
      }
    }
    if (!isRange(fig.xRange)) problems.push('plot figure needs xRange [low, high]');
    if (fig.yRange !== undefined && !isRange(fig.yRange))
      problems.push('yRange must be [low, high]');
  } else {
    problems.push(
      `unknown figure kind "${String(fig.kind)}"; use one of ${FIGURE_KINDS.join(', ')}`,
    );
  }
  return problems;
}

function drawLimit(fig: LimitFigure, box: Box, theme: SlideTheme): PPTElement[] {
  const f = compileFormula(fig.f);
  const a = fig.a;
  const xRange = fig.xRange ?? [a - 1, a + 1];
  const marks = fig.marks ?? [];
  const yRange =
    fig.yRange ??
    autoYRange(
      [f],
      xRange,
      marks.map((m) => m.y),
    );
  const bottomPad = 30;
  const { sx, sy, plotBottom } = scale(box, xRange, yRange, bottomPad);
  const map = { sx, sy, top: box.top, bottom: plotBottom };
  const out: PPTElement[] = [];
  const used = new Occupied();
  const plotBox: Box = {
    left: box.left,
    top: box.top,
    width: box.width,
    height: plotBottom - box.top,
  };

  out.push(
    line([box.left, plotBottom], [box.left + box.width, plotBottom], {
      color: theme.axis,
      width: 1.5,
    }),
  );
  out.push(
    line([sx(a), box.top], [sx(a), plotBottom], { color: theme.axis, width: 1, dashed: true }),
  );
  // Readouts keep off the dashed line; labels beside a dot may touch it.
  const guide: Rect = { left: sx(a) - 1, top: box.top, width: 2, height: plotBottom - box.top };
  out.push(
    text(
      `x = ${fmt(a)}`,
      { left: sx(a) - 50, top: plotBottom + 2, width: 100 },
      { fontSize: 13, color: theme.title, bold: true, align: 'center', lines: 1 },
      theme,
    ),
  );

  const eps = (xRange[1] - xRange[0]) * 1e-4;
  const sides = [
    { name: 'left', x0: xRange[0], x1: a - eps, color: theme.left },
    { name: 'right', x0: xRange[1], x1: a + eps, color: theme.right },
  ] as const;
  for (const side of sides) {
    const parts = runs(f, side.x0, side.x1, map, yRange);
    parts.forEach((run, i) => {
      used.addRun(run);
      const c = curve(run, { color: side.color, name: `${side.name} side` });
      if (c) out.push(c);
      // The arrow goes on the run that reaches a: the last one.
      if (i === parts.length - 1) {
        const arrow = arrowOn(run, 0.55, side.color, `${side.name} arrow`);
        if (arrow) out.push(arrow);
      }
    });
  }

  const placedMarks = marks.map((mark) => {
    const color =
      mark.side === 'left'
        ? theme.left
        : mark.side === 'right'
          ? theme.right
          : mark.side === 'both'
            ? theme.title
            : mark.open
              ? theme.right
              : theme.left;
    const y = Math.min(Math.max(sy(mark.y), box.top), plotBottom);
    out.push(
      dot([sx(a), y], {
        color,
        open: mark.open,
        background: theme.background,
        name: 'limit point',
      }),
    );
    used.addRect({ left: sx(a) - 8, top: y - 8, width: 16, height: 16 });
    return { mark, color, y };
  });
  for (const { mark, color, y } of placedMarks) {
    if (!mark.label) continue;
    const width = Math.min(120, 30 + mark.label.length * 8.5);
    const h = 26;
    const x = sx(a);
    // A side's own label goes across from its curve first.
    const leftFirst = mark.side === 'right';
    const beside = [
      { left: x + 14, top: y - h / 2 },
      { left: x - 14 - width, top: y - h / 2 },
    ];
    const above = [
      { left: x + 6, top: y - h - 14 },
      { left: x - 6 - width, top: y - h - 14 },
      { left: x + 6, top: y + 14 },
      { left: x - 6 - width, top: y + 14 },
    ];
    const order = leftFirst
      ? [beside[1], beside[0], above[1], above[0], above[3], above[2]]
      : [beside[0], beside[1], ...above];
    const spot = used.pick(
      order.map((c) => ({ ...c, width, height: h })),
      plotBox,
    );
    const onLeft = spot.left < x;
    out.push(
      text(
        mark.label,
        { left: spot.left - 10, top: spot.top - 8, width: spot.width + 20 },
        {
          fontSize: 14,
          color,
          bold: true,
          align: onLeft ? 'right' : 'left',
          lines: 1,
          name: 'height label',
        },
        theme,
      ),
    );
  }

  if (fig.readouts !== false) {
    const near = NEAR * Math.max(1, Math.abs(a));
    const readouts = [
      { side: 'left' as const, x: a - near, color: theme.left },
      { side: 'right' as const, x: a + near, color: theme.right },
    ];
    const values = readouts.map((r) => f(r.x));
    const labels = readouts.map((r, i) => `f(${fmt(r.x)}) = ${fmt(values[i])}`);
    const width = Math.ceil(Math.max(...labels.map((l) => textWidth(l, 13)))) + 8;
    const h = 22;
    used.addRect(guide);
    // Both readouts as a stacked pair, in the free spot nearest a lower corner;
    // the whole plot is searched on a grid, so a curve never runs through them.
    const pair = (left: number, top: number): [Rect, Rect] => [
      { left, top, width, height: h },
      { left, top: top + h + 2, width, height: h },
    ];
    const lefts: number[] = [];
    for (let x = box.left + 2; x + width <= box.left + box.width - 2; x += 8) lefts.push(x);
    const tops: number[] = [];
    for (let y = plotBottom - 2 * h - 8; y >= box.top + 2; y -= 6) tops.push(y);
    const right = box.left + box.width - width - 2;
    const candidates = tops
      .flatMap((top) => lefts.map((left) => ({ left, top })))
      .map((c) => ({
        ...c,
        cost:
          Math.min(Math.abs(c.left - right), Math.abs(c.left - box.left - 2)) +
          (plotBottom - c.top) * 1.5,
      }))
      .sort((p, q) => p.cost - q.cost);
    const firstFree = () =>
      candidates
        .map((c) => pair(c.left, c.top))
        .find(([p, q]) => !used.hits(p, 3) && !used.hits(q, 3));
    // Each readout alone on its own side of a, as near the bottom as it fits,
    // in one line or, failing that, two (a blow-up leaves little room).
    const apart = (lines: 1 | 2): Rect[] | undefined => {
      const rects: Rect[] = [];
      for (const [i, r] of readouts.entries()) {
        const w =
          lines === 1
            ? Math.ceil(textWidth(labels[i], 13)) + 8
            : Math.ceil(Math.max(...labels[i].split(' = ').map((part) => textWidth(part, 13)))) +
              16;
        const hh = lines === 1 ? h : 2 * h - 2;
        const half =
          r.side === 'left'
            ? [box.left + 2, sx(a) - 4 - w]
            : [sx(a) + 4, box.left + box.width - 2 - w];
        let found: Rect | undefined;
        for (let top = box.top + 2; top + hh <= plotBottom - 4 && !found; top += 6) {
          for (let left = half[0]; left <= half[1] && !found; left += 6) {
            const rect = { left, top, width: w, height: hh };
            if (
              !used.hits(rect, 3) &&
              !rects.some(
                (o) =>
                  o.left < left + w &&
                  o.left + o.width > left &&
                  o.top < top + hh &&
                  o.top + o.height > top,
              )
            ) {
              found = rect;
            }
          }
        }
        if (!found) return undefined;
        rects.push(found);
      }
      return rects;
    };
    let lineCount = 1;
    let chosen: Rect[] | undefined = firstFree() ?? apart(1);
    if (!chosen) {
      chosen = apart(2);
      if (chosen) lineCount = 2;
    }
    if (!chosen) {
      // Last resort: cross the dashed line.
      used.removeRect(guide);
      chosen = firstFree() ?? pair(right, box.top + 2);
    }
    const spots: Rect[] = [];
    chosen.forEach((rect, i) => {
      used.addRect(rect);
      spots[i] = rect;
    });
    readouts.forEach((r, i) => {
      const v = values[i];
      const spot = spots[i];
      if (!Number.isFinite(v) || !spot) return;
      const right = spot.left > box.left + box.width / 2;
      out.push(
        text(
          lineCount === 2 ? labels[i].replace(' = ', '\n= ') : labels[i],
          { left: spot.left - 10, top: spot.top - 10, width: spot.width + 20 },
          {
            fontSize: 13,
            color: r.color,
            align: right ? 'right' : 'left',
            lines: lineCount,
            name: `${r.side} readout`,
          },
          theme,
        ),
      );
    });
  }
  return out;
}

function drawPlot(fig: PlotFigure, box: Box, theme: SlideTheme): PPTElement[] {
  const fs = fig.curves.map((c) => compileFormula(c.f));
  const pointYs = (fig.points ?? []).map((p) => p.y ?? fs[0](p.x)).filter(Number.isFinite);
  const yRange = fig.yRange ?? autoYRange(fs, fig.xRange, pointYs);
  const { sx, sy, plotBottom } = scale(box, fig.xRange, yRange, 24);
  const map = { sx, sy, top: box.top, bottom: plotBottom };
  const out: PPTElement[] = [];
  const colors = [theme.accent, theme.right, theme.left];

  // Axes where zero is in range, else along the edges.
  const xAxisY = yRange[0] <= 0 && 0 <= yRange[1] ? sy(0) : plotBottom;
  const yAxisX = fig.xRange[0] <= 0 && 0 <= fig.xRange[1] ? sx(0) : box.left;
  out.push(
    line([box.left, xAxisY], [box.left + box.width, xAxisY], {
      color: theme.axis,
      width: 1.5,
      arrow: true,
    }),
  );
  out.push(
    line([yAxisX, plotBottom], [yAxisX, box.top], { color: theme.axis, width: 1.5, arrow: true }),
  );
  out.push(
    text(
      'x',
      { left: box.left + box.width - 24, top: xAxisY - 4, width: 30 },
      { fontSize: 13, color: theme.muted, lines: 1 },
      theme,
    ),
  );
  out.push(
    text(
      'y',
      { left: yAxisX + 2, top: box.top - 8, width: 30 },
      { fontSize: 13, color: theme.muted, lines: 1 },
      theme,
    ),
  );

  const used = new Occupied();
  const plotBox: Box = {
    left: box.left,
    top: box.top,
    width: box.width,
    height: plotBottom - box.top,
  };
  used.addRect({ left: box.left, top: xAxisY - 1, width: box.width, height: 2 });
  used.addRect({ left: yAxisX - 1, top: box.top, width: 2, height: plotBottom - box.top });
  used.addRect({ left: box.left + box.width - 24, top: xAxisY - 4, width: 24, height: 22 });
  used.addRect({ left: yAxisX + 2, top: box.top - 8, width: 20, height: 22 });
  const curveRuns = fs.map((f) => runs(f, fig.xRange[0], fig.xRange[1], map, yRange));
  curveRuns.flat().forEach((run) => used.addRun(run));
  curveRuns.forEach((parts, i) => {
    const color = colors[i % colors.length];
    for (const run of parts) {
      const c = curve(run, { color, name: `curve ${i + 1}` });
      if (c) out.push(c);
    }
  });

  for (const p of fig.points ?? []) {
    const y = p.y ?? fs[0](p.x);
    if (!Number.isFinite(y)) continue;
    const center: [number, number] = [sx(p.x), Math.min(Math.max(sy(y), box.top), plotBottom)];
    out.push(
      dot(center, {
        color: theme.title,
        open: p.open,
        background: theme.background,
        name: 'point',
      }),
    );
    used.addRect({ left: center[0] - 7, top: center[1] - 7, width: 14, height: 14 });
    if (p.label) {
      const w = Math.ceil(textWidth(p.label, 14, true)) + 8;
      const h = 24;
      const spot = used.pick(
        [
          { left: center[0] + 10, top: center[1] - h - 6, width: w, height: h },
          { left: center[0] - 10 - w, top: center[1] - h - 6, width: w, height: h },
          { left: center[0] + 12, top: center[1] + 6, width: w, height: h },
          { left: center[0] - 12 - w, top: center[1] + 6, width: w, height: h },
          { left: center[0] + 14, top: center[1] - h / 2, width: w, height: h },
          { left: center[0] - 14 - w, top: center[1] - h / 2, width: w, height: h },
        ],
        plotBox,
      );
      out.push(
        text(
          p.label,
          { left: spot.left - 10, top: spot.top - 9, width: spot.width + 20 },
          { fontSize: 14, color: theme.title, bold: true, lines: 1, name: 'point label' },
          theme,
        ),
      );
    }
  }

  // Curve labels: beside the curve, as far along it as there is room.
  curveRuns.forEach((parts, i) => {
    const label = fig.curves[i].label;
    if (!label) return;
    const color = colors[i % colors.length];
    const w = Math.ceil(textWidth(label, 14, true)) + 8;
    const h = 24;
    const pts = parts.flat();
    const candidates: Rect[] = [];
    for (let k = pts.length - 1; k >= 0; k -= Math.max(1, Math.floor(pts.length / 24))) {
      const [x, y] = pts[k];
      candidates.push(
        { left: x - w - 8, top: y - h - 4, width: w, height: h },
        { left: x + 8, top: y + 4, width: w, height: h },
        { left: x - w - 8, top: y + 6, width: w, height: h },
        { left: x + 8, top: y - h - 6, width: w, height: h },
      );
    }
    if (candidates.length === 0) return;
    const spot = used.pick(candidates, plotBox);
    out.push(
      text(
        label,
        { left: spot.left - 10, top: spot.top - 9, width: spot.width + 20 },
        { fontSize: 14, color, bold: true, lines: 1, name: `curve ${i + 1} label` },
        theme,
      ),
    );
  });
  return out;
}

/** Draw a figure into a box. The figure must pass figureProblems first. */
export function drawFigure(figure: Figure, box: Box, theme: SlideTheme): PPTElement[] {
  return figure.kind === 'limit' ? drawLimit(figure, box, theme) : drawPlot(figure, box, theme);
}

/**
 * mathkit: ready-made parts for interactive math scenes.
 *
 * A generated interactive page loads this module from the app's hosted
 * vendor directory and only describes the math (the functions, the point
 * being approached, the words); the kit draws the graph, the moving points,
 * the slider and the readouts, so every page looks and behaves the same and
 * the model writes a few lines of configuration instead of a whole widget.
 *
 * Dependency-free ES module. The drawing functions are pure (they return SVG
 * markup), so they can be tested and rendered on a server as well.
 *
 *   import { limitExplorer } from '/vendor/interactive/mathkit@0.1.0/mathkit.js';
 *   const widget = limitExplorer(document.getElementById('app'), { a: 1, cases: [...] });
 *   widget.set({ caseId: 'jump', t: 0.8 });
 */

/** Colors and sizes, read from CSS custom properties when the page sets them. */
export const DEFAULT_THEME = {
  curve: '#8b7cf6',
  left: '#2bb37a',
  right: '#f06a35',
  axis: '#9a9a9a',
  guide: '#9a9a9a',
  text: '#d9d9d9',
  muted: '#9a9a9a',
  background: 'transparent',
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, digits) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

/** Map the math window onto the drawing box. */
export function makeScale({ xRange, yRange, width, height, pad = 32 }) {
  const [x0, x1] = xRange;
  const [y0, y1] = yRange;
  const sx = (x) => pad + ((x - x0) / (x1 - x0)) * (width - 2 * pad);
  const sy = (y) => height - pad - ((y - y0) / (y1 - y0)) * (height - 2 * pad);
  return { sx, sy, x0, x1, y0, y1, width, height, pad };
}

/**
 * Sample `f` over the window into polyline pieces. A piece ends where `f` is
 * not finite, leaves the window far, or jumps (a step larger than `jump` of
 * the window's height), so holes, jumps and blow-ups draw as breaks rather
 * than vertical strokes.
 *
 * @param {(x: number) => number} f
 * @param {{ x0: number, x1: number, y0: number, y1: number }} scale
 * @param {{ samples?: number, jump?: number, breakAt?: number[] }} [options]
 */
export function sampleCurve(
  f,
  { x0, x1, y0, y1 },
  { samples = 600, jump = 0.5, breakAt = [] } = {},
) {
  const pieces = [];
  let piece = [];
  const span = y1 - y0;
  const end = () => {
    if (piece.length > 1) pieces.push(piece);
    piece = [];
  };
  let prev = null;
  for (let i = 0; i <= samples; i += 1) {
    const x = x0 + ((x1 - x0) * i) / samples;
    if (breakAt.some((b) => prev !== null && prev.x < b && x >= b)) end();
    const y = f(x);
    if (!Number.isFinite(y) || y > y1 + 3 * span || y < y0 - 3 * span) {
      end();
      prev = null;
      continue;
    }
    if (prev && Math.abs(y - prev.y) > jump * span) end();
    piece.push({ x, y });
    prev = { x, y };
  }
  end();
  return pieces;
}

/** Ticks at whole numbers (or a given step) inside a range. */
export function ticks([lo, hi], step = 1) {
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(round(v, 6));
  return out;
}

/**
 * The two points approaching `a` for a slider position `t` in [0, 1]:
 * t = 0 starts at the window's edges, t = 1 is (almost) at `a`.
 */
export function approachPoints(a, t, [x0, x1]) {
  const s = 1 - clamp(t, 0, 0.995);
  return { left: a - (a - x0) * s, right: a + (x1 - a) * s };
}

/** What the readouts and the conclusion say for one case at one position. */
export function limitReadout(c, a, t, xRange) {
  const { left, right } = approachPoints(a, t, xRange);
  const fl = c.f(left);
  const fr = c.f(right);
  return {
    left: { x: round(left, 3), y: Number.isFinite(fl) ? round(fl, 4) : null },
    right: { x: round(right, 3), y: Number.isFinite(fr) ? round(fr, 4) : null },
  };
}

let clipCount = 0;

/** The graph of one case at one slider position, as SVG markup. */
export function limitSvg(
  c,
  { a, t, xRange, yRange, width = 720, height = 400, theme = DEFAULT_THEME },
) {
  const scale = makeScale({ xRange, yRange, width, height });
  const { sx, sy, x0, x1, y0, y1 } = scale;
  // Curves are cut at the plot's edges, so a blow-up leaves through the top.
  clipCount += 1;
  const clipId = `mk-plot-${clipCount}`;
  const pad = scale.pad;
  const parts = [
    `<defs><clipPath id="${clipId}"><rect x="${pad}" y="${pad}" width="${width - 2 * pad}" height="${height - 2 * pad}"/></clipPath></defs>`,
  ];

  // Axes at x = 0 and y = 0 when they are in the window, else on the edges.
  const ax = clamp(0, x0, x1);
  const ay = clamp(0, y0, y1);
  parts.push(
    `<line x1="${sx(x0)}" y1="${sy(ay)}" x2="${sx(x1)}" y2="${sy(ay)}" stroke="${theme.axis}" stroke-width="1"/>`,
    `<line x1="${sx(ax)}" y1="${sy(y0)}" x2="${sx(ax)}" y2="${sy(y1)}" stroke="${theme.axis}" stroke-width="1"/>`,
  );
  for (const x of ticks(xRange)) {
    parts.push(
      `<text x="${sx(x)}" y="${sy(ay) + 18}" fill="${theme.muted}" font-size="12" text-anchor="middle">${x}</text>`,
    );
  }
  for (const y of ticks(yRange)) {
    if (y === 0) continue;
    parts.push(
      `<text x="${sx(ax) - 10}" y="${sy(y) + 4}" fill="${theme.muted}" font-size="12" text-anchor="end">${y}</text>`,
    );
  }

  // The vertical line at a.
  parts.push(
    `<line x1="${sx(a)}" y1="${sy(y0)}" x2="${sx(a)}" y2="${sy(y1)}" stroke="${theme.guide}" stroke-width="1" stroke-dasharray="3 4"/>`,
  );

  // The curve, broken at a and wherever it jumps or leaves the window.
  for (const piece of sampleCurve(c.f, scale, { breakAt: [a] })) {
    const d = piece
      .map((p, i) => `${i ? 'L' : 'M'}${round(sx(p.x), 2)},${round(sy(p.y), 2)}`)
      .join('');
    parts.push(
      `<path d="${d}" fill="none" stroke="${theme.curve}" stroke-width="2.5" clip-path="url(#${clipId})"/>`,
    );
  }

  // Open and closed dots the case declares (a hole, a jump's two ends).
  for (const dot of c.dots ?? []) {
    parts.push(
      `<circle cx="${sx(dot.x)}" cy="${sy(dot.y)}" r="6" fill="${dot.open ? 'none' : theme.curve}" stroke="${theme.curve}" stroke-width="2"/>`,
    );
  }

  // The two moving points with their dashed guides to the axes.
  const { left, right } = approachPoints(a, t, xRange);
  for (const [x, color] of [
    [left, theme.left],
    [right, theme.right],
  ]) {
    const y = c.f(x);
    if (!Number.isFinite(y) || y < y0 || y > y1) continue;
    parts.push(
      `<line x1="${sx(ax)}" y1="${sy(y)}" x2="${sx(x)}" y2="${sy(y)}" stroke="${color}" stroke-width="1" stroke-dasharray="4 3"/>`,
      `<line x1="${sx(x)}" y1="${sy(y)}" x2="${sx(x)}" y2="${sy(ay)}" stroke="${color}" stroke-width="1" stroke-dasharray="4 3"/>`,
      `<circle cx="${sx(x)}" cy="${sy(y)}" r="7" fill="${color}"/>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(c.formula)}" style="background:${theme.background};font-family:system-ui,sans-serif">${parts.join('')}</svg>`;
}

/** Theme from the page's CSS custom properties (--mk-curve, --mk-left, ...), else the defaults. */
function themeFrom(el) {
  const css = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const read = (name, fallback) => (css && css.getPropertyValue(name).trim()) || fallback;
  const theme = {};
  for (const [key, value] of Object.entries(DEFAULT_THEME)) theme[key] = read(`--mk-${key}`, value);
  return theme;
}

const STYLE = `
.mk{color:var(--mk-text,#d9d9d9);font:14px/1.4 system-ui,sans-serif;max-width:760px}
.mk-tabs{display:flex;gap:8px;margin-bottom:8px}
.mk-tab{background:transparent;color:inherit;border:1px solid var(--mk-border,#555);border-radius:8px;padding:6px 14px;cursor:pointer;font:inherit}
.mk-tab[aria-pressed="true"]{background:var(--mk-active,#2b3a4a);border-color:var(--mk-active-border,#4a6a8a)}
.mk-formula{color:var(--mk-muted,#9a9a9a);margin:4px 0 6px}
.mk-slider{display:flex;align-items:center;gap:12px;margin:8px 0}
.mk-slider input{flex:1}
.mk-cards{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.mk-card{background:var(--mk-card,rgba(255,255,255,.06));border-radius:8px;padding:10px 14px}
.mk-card .mk-side{font-size:13px}
.mk-card .mk-x{color:var(--mk-muted,#9a9a9a);font-size:13px}
.mk-card .mk-y{font-size:20px;font-weight:600}
.mk-conclusion{font-weight:600;margin-top:12px;min-height:1.4em}
`;

/**
 * Mount a limit explorer: one tab per case, a slider that moves two points
 * toward x = a from both sides, live f(x) readouts, and each case's
 * conclusion once the points are close.
 *
 * Options: { a, cases: [{ id, label, formula, f, dots?, conclusion }],
 *            xRange?, yRange?, sliderLabel?, leftLabel?, rightLabel?, showConclusionAt? }
 * Returns { set({ caseId?, t? }), state() }.
 */
export function limitExplorer(root, options) {
  const a = options.a;
  const cases = options.cases;
  const xRange = options.xRange ?? [a - 2, a + 2];
  const yRange = options.yRange ?? [0, 4];
  const showAt = options.showConclusionAt ?? 0.6;
  const doc = root.ownerDocument;
  let current = cases[0].id;
  let t = 0.3;

  if (!doc.getElementById('mk-style')) {
    const style = doc.createElement('style');
    style.id = 'mk-style';
    style.textContent = STYLE;
    doc.head.appendChild(style);
  }

  root.classList.add('mk');
  root.innerHTML = `
    <div class="mk-tabs" role="group">${cases
      .map(
        (c) =>
          `<button class="mk-tab" data-case="${esc(c.id)}" aria-pressed="false">${esc(c.label)}</button>`,
      )
      .join('')}</div>
    <div class="mk-formula"></div>
    <div class="mk-graph"></div>
    <label class="mk-slider"><span>${esc(options.sliderLabel ?? `Move closer to x = ${a}`)}</span>
      <input type="range" min="0" max="1000" value="${Math.round(t * 1000)}" data-var="t" id="t-slider"></label>
    <div class="mk-cards">
      <div class="mk-card"><div class="mk-side" style="color:var(--mk-left,${DEFAULT_THEME.left})">${esc(options.leftLabel ?? 'From the left')}</div><div class="mk-x" data-side="left-x"></div><div class="mk-y" data-side="left-y"></div></div>
      <div class="mk-card"><div class="mk-side" style="color:var(--mk-right,${DEFAULT_THEME.right})">${esc(options.rightLabel ?? 'From the right')}</div><div class="mk-x" data-side="right-x"></div><div class="mk-y" data-side="right-y"></div></div>
    </div>
    <div class="mk-conclusion" aria-live="polite"></div>`;

  const q = (sel) => root.querySelector(sel);
  const slider = q('input[type=range]');

  function draw() {
    const c = cases.find((x) => x.id === current) ?? cases[0];
    for (const tab of root.querySelectorAll('.mk-tab')) {
      tab.setAttribute('aria-pressed', String(tab.dataset.case === c.id));
    }
    q('.mk-formula').textContent = c.formula;
    q('.mk-graph').innerHTML = limitSvg(c, { a, t, xRange, yRange, theme: themeFrom(root) });
    const r = limitReadout(c, a, t, xRange);
    const fmt = (v) => (v === null ? 'undefined' : v.toFixed(4));
    q('[data-side=left-x]').textContent = `x = ${r.left.x.toFixed(3)}`;
    q('[data-side=left-y]').textContent = `f(x) = ${fmt(r.left.y)}`;
    q('[data-side=right-x]').textContent = `x = ${r.right.x.toFixed(3)}`;
    q('[data-side=right-y]').textContent = `f(x) = ${fmt(r.right.y)}`;
    q('.mk-conclusion').textContent = t >= showAt ? (c.conclusion ?? '') : '';
  }

  root.addEventListener('click', (event) => {
    const tab = event.target.closest?.('.mk-tab');
    if (!tab) return;
    current = tab.dataset.case;
    draw();
  });
  slider.addEventListener('input', () => {
    t = Number(slider.value) / 1000;
    draw();
  });

  draw();

  return {
    set(next) {
      if (next.caseId && cases.some((c) => c.id === next.caseId)) current = next.caseId;
      if (typeof next.t === 'number') {
        t = clamp(next.t, 0, 1);
        slider.value = String(Math.round(t * 1000));
      }
      draw();
    },
    state: () => ({ caseId: current, t }),
  };
}

/**
 * Answer OpenMAIC's widget actions (SET_WIDGET_STATE, HIGHLIGHT_ELEMENT) for
 * a widget made with this kit, so the teacher can drive it during class.
 */
export function listenForWidgetActions(win, widget, root) {
  win.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'SET_WIDGET_STATE' && data.state) widget.set(data.state);
    if (data.type === 'HIGHLIGHT_ELEMENT' && data.target) {
      const el = root.querySelector(data.target);
      if (!el) return;
      el.style.outline = '3px solid #f5c542';
      el.style.outlineOffset = '3px';
      setTimeout(() => {
        el.style.outline = '';
      }, 2000);
    }
  });
}

// ---------------------------------------------------------------------------
// Slide parts: still (or gently animated) figures for normal slides.
// ---------------------------------------------------------------------------

/** Slide colors: a dark and a light set, matching the classroom themes. */
export const SLIDE_THEMES = {
  dark: {
    background: '#1f2433',
    title: '#e8ecf4',
    text: '#b9c0cf',
    muted: '#8a93a6',
    axis: '#5c6478',
    left: '#3ee0a6',
    right: '#ff9466',
    mono: 'ui-monospace, "DejaVu Sans Mono", monospace',
  },
  light: {
    background: '#f4f6f5',
    title: '#1d2430',
    text: '#4a5262',
    muted: '#6b7282',
    axis: '#8a93a6',
    left: '#0f7a55',
    right: '#c2461b',
    mono: 'ui-monospace, "DejaVu Sans Mono", monospace',
  },
};

/** An arrowhead at the middle of a polyline, pointing along it. */
function midArrow(points, color, size = 9) {
  const i = Math.max(1, Math.floor(points.length * 0.55));
  const [x1, y1] = points[i - 1];
  const [x2, y2] = points[i];
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const tip = [x2, y2];
  const back = (da) => [x2 - size * Math.cos(angle + da), y2 - size * Math.sin(angle + da)];
  const [l, r] = [back(0.45), back(-0.45)];
  return `<path d="M${tip[0]},${tip[1]}L${l[0]},${l[1]}L${r[0]},${r[1]}Z" fill="${color}"/>`;
}

/**
 * One panel of a limit comparison: the curve from the left in the left color
 * and from the right in the right color, each with an arrow walking toward
 * x = a, the heights they reach, and f just beside a. With `animate`, a dot
 * walks along each side toward a (SVG animation, so it plays in a browser and
 * holds still in an export).
 */
export function limitPanelSvg(
  c,
  {
    a,
    xRange,
    yRange,
    width = 300,
    height = 230,
    theme = SLIDE_THEMES.dark,
    animate = false,
    near = 0.001,
  },
) {
  const scale = makeScale({ xRange, yRange, width, height, pad: 10 });
  const { sx, sy, y0, y1 } = scale;
  const bottom = height - 26;
  const syc = (y) => Math.min(sy(y), bottom);
  const parts = [];
  clipCount += 1;
  const clipId = `mk-panel-${clipCount}`;
  parts.push(
    `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${width}" height="${bottom}"/></clipPath></defs>`,
    `<line x1="${sx(xRange[0])}" y1="${bottom}" x2="${sx(xRange[1])}" y2="${bottom}" stroke="${theme.axis}" stroke-width="1.5"/>`,
    `<line x1="${sx(a)}" y1="${sy(y1)}" x2="${sx(a)}" y2="${bottom}" stroke="${theme.axis}" stroke-width="1" stroke-dasharray="3 4"/>`,
    `<text x="${sx(a)}" y="${height - 6}" fill="${theme.title}" font-size="13" font-weight="600" text-anchor="middle">x = ${a}</text>`,
  );

  const sides = [
    { name: 'left', from: xRange[0], to: a - 1e-6, color: theme.left },
    { name: 'right', from: xRange[1], to: a + 1e-6, color: theme.right },
  ];
  for (const side of sides) {
    const pts = [];
    const n = 160;
    for (let i = 0; i <= n; i += 1) {
      const x = side.from + ((side.to - side.from) * i) / n;
      const y = c.f(x);
      if (!Number.isFinite(y) || y > y1 + 50 * (y1 - y0)) continue;
      pts.push([round(sx(x), 2), round(sy(Math.min(y, y1 + (y1 - y0))), 2)]);
    }
    if (pts.length < 2) continue;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('');
    parts.push(
      `<path id="${clipId}-${side.name}" d="${d}" fill="none" stroke="${side.color}" stroke-width="3" stroke-linecap="round" clip-path="url(#${clipId})"/>`,
    );
    // The arrow sits on the visible part of the side, pointing toward a.
    const visible = pts.filter((p) => p[1] >= 0 && p[1] <= bottom);
    if (visible.length > 2) parts.push(midArrow(visible, side.color));
    if (animate) {
      parts.push(
        `<circle r="5" fill="${side.color}" clip-path="url(#${clipId})"><animateMotion dur="3s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines="0.4 0 0.2 1"><mpath href="#${clipId}-${side.name}"/></animateMotion></circle>`,
      );
    }
  }

  // Where each side heads: an open or closed dot and its label.
  for (const mark of c.marks ?? []) {
    const color =
      mark.side === 'right' ? theme.right : mark.side === 'left' ? theme.left : theme.title;
    const x = sx(a);
    const y = syc(mark.y);
    parts.push(
      `<circle cx="${x}" cy="${y}" r="6" fill="${mark.open ? theme.background : color}" stroke="${color}" stroke-width="2.5"/>`,
    );
    if (mark.label) {
      const anchor = mark.labelAt === 'left' ? 'end' : 'start';
      const dx = mark.labelAt === 'left' ? -12 : 12;
      parts.push(
        `<text x="${x + dx}" y="${y + 5}" fill="${color}" font-size="14" font-weight="600" text-anchor="${anchor}">${esc(mark.label)}</text>`,
      );
    }
  }
  if (c.guide !== undefined) {
    parts.push(
      `<line x1="${sx(xRange[0])}" y1="${sy(c.guide)}" x2="${sx(xRange[1])}" y2="${sy(c.guide)}" stroke="${theme.axis}" stroke-width="1" stroke-dasharray="4 4"/>`,
    );
  }

  // f just beside a, from each side: the numbers that make the point.
  const fmt = (v) =>
    Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(round(v, 3));
  const readouts = c.readouts ?? [
    { side: 'left', x: c.readoutAt?.left ?? [sx(a) + 20, bottom - 34] },
    { side: 'right', x: c.readoutAt?.right ?? [sx(a) + 20, bottom - 14] },
  ];
  for (const r of readouts) {
    const v = c.f(r.side === 'left' ? a - near : a + near);
    if (!Number.isFinite(v)) continue;
    parts.push(
      `<text x="${r.x[0]}" y="${r.x[1]}" fill="${r.side === 'left' ? theme.left : theme.right}" font-size="13" font-family='${theme.mono}' text-anchor="${r.anchor ?? 'start'}">f = ${fmt(v)}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="system-ui, 'DejaVu Sans', sans-serif">${parts.join('')}</svg>`;
}

/** Wrap text into lines of at most `max` characters, on word boundaries. */
function wrap(text, max) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    if ((line + ' ' + word).trim().length > max && line) {
      lines.push(line);
      line = word;
    } else {
      line = (line + ' ' + word).trim();
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A ready-made slide layout: a title, a subtitle that may color words
 * ({left:word} and {right:word}), and up to three panels side by side, each
 * with a figure and a caption (a heading, a formula line and a sentence).
 * The layout places everything; a scene only supplies the words and figures.
 */
export function comparisonSlideSvg({
  title,
  subtitle,
  panels,
  width = 1000,
  height = 562,
  theme = SLIDE_THEMES.dark,
}) {
  const pad = 64;
  const gap = 28;
  const panelWidth = (width - 2 * pad - gap * (panels.length - 1)) / panels.length;
  const out = [
    `<rect width="${width}" height="${height}" rx="12" fill="${theme.background}"/>`,
    `<text x="${pad}" y="${pad + 30}" fill="${theme.title}" font-size="34" font-weight="700">${esc(title)}</text>`,
  ];
  if (subtitle) {
    const spans = String(subtitle)
      .split(/(\{(?:left|right):[^}]+\})/)
      .map((piece) => {
        const m = /^\{(left|right):([^}]+)\}$/.exec(piece);
        return m
          ? `<tspan fill="${theme[m[1]]}" font-weight="700">${esc(m[2])}</tspan>`
          : esc(piece);
      })
      .join('');
    out.push(
      `<text x="${pad}" y="${pad + 66}" fill="${theme.text}" font-size="17">${spans}</text>`,
    );
  }
  panels.forEach((panel, i) => {
    const x = pad + i * (panelWidth + gap);
    const figureTop = pad + 92;
    const figure = panel.figure
      .replace(/^<svg[^>]*viewBox="0 0 (\d+) (\d+)"[^>]*>/, (m, w, h) => {
        const k = panelWidth / Number(w);
        return `<g transform="translate(${x},${figureTop}) scale(${round(k, 4)})">`;
      })
      .replace(/<\/svg>$/, '</g>');
    out.push(figure);
    let y = figureTop + 250;
    out.push(
      `<text x="${x}" y="${y}" fill="${theme.title}" font-size="20" font-weight="700">${esc(panel.heading)}</text>`,
    );
    y += 28;
    if (panel.formula) {
      out.push(
        `<text x="${x}" y="${y}" fill="${theme.title}" font-size="15" font-weight="600">${esc(panel.formula)}</text>`,
      );
      y += 28;
    }
    for (const line of wrap(panel.text ?? '', Math.floor(panelWidth / 8.2))) {
      out.push(`<text x="${x}" y="${y}" fill="${theme.text}" font-size="15">${esc(line)}</text>`);
      y += 21;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="system-ui, 'DejaVu Sans', sans-serif">${out.join('')}</svg>`;
}

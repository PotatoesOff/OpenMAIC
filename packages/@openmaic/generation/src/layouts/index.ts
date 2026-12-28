export {
  compileFormula,
  formulaError,
  parseFormula,
  FormulaError,
  MAX_FORMULA_LENGTH,
} from './expr.js';
export { drawFigure, figureProblems, FIGURE_KINDS } from './figures.js';
export type { Figure, LimitFigure, LimitMark, PlotFigure, PlotPoint } from './figures.js';
export { compileLayout, layoutProblems, LAYOUT_NAMES, CANVAS } from './layouts.js';
export type { CompiledSlide, LayoutSpec, Panel, Point, Step } from './layouts.js';
export { SLIDE_THEMES, slideTheme } from './theme.js';
export type { SlideTheme } from './theme.js';
export { checkLayoutSpec, generateLayoutSlide } from './generate.js';
export type { LayoutSlideOptions } from './generate.js';

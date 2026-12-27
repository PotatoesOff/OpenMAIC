/**
 * Server-only settings for slides made from ready-made layouts. Kept apart
 * from the other feature flags so tests that mock those don't need to know
 * about these.
 */

/**
 * Slides are made from ready-made layouts: the model fills in a layout and
 * the code places every element and draws math figures from formulas.
 * Server-only, read per scene. Slides with images or video keep the
 * free-form path.
 */
export function isSlideLayoutsEnabled(): boolean {
  const value = process.env.OPENMAIC_SLIDE_LAYOUTS;
  return value === 'true' || value === '1';
}

/** The layouts' color theme: `dark` (default) or `light`. */
export function slideLayoutTheme(): 'dark' | 'light' {
  return process.env.OPENMAIC_SLIDE_THEME === 'light' ? 'light' : 'dark';
}

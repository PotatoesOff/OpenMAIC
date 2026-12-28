/**
 * The two slide themes the ready-made layouts draw in. Two meaning colors,
 * `left` and `right`, carry the comparison on a slide (from the left / from
 * the right, before / after, option A / option B); `accent` marks the one
 * thing to look at. Nothing else on a slide is colored.
 */
export interface SlideTheme {
  name: 'dark' | 'light';
  background: string;
  title: string;
  text: string;
  muted: string;
  axis: string;
  panel: string;
  left: string;
  right: string;
  accent: string;
  font: string;
}

export const SLIDE_THEMES: Record<SlideTheme['name'], SlideTheme> = {
  dark: {
    name: 'dark',
    background: '#1f2433',
    title: '#e8ecf4',
    text: '#b9c0cf',
    muted: '#8a93a6',
    axis: '#5c6478',
    panel: '#283044',
    left: '#3ee0a6',
    right: '#ff9466',
    accent: '#7cb4ff',
    font: '',
  },
  light: {
    name: 'light',
    background: '#f4f6f5',
    title: '#1d2430',
    text: '#4a5262',
    muted: '#6b7282',
    axis: '#8a93a6',
    panel: '#e6eaee',
    left: '#0f7a55',
    right: '#c2461b',
    accent: '#2f62c9',
    font: '',
  },
};

export function slideTheme(name: unknown): SlideTheme {
  return name === 'light' ? SLIDE_THEMES.light : SLIDE_THEMES.dark;
}

// Day and night (spec/16 § Screens): dark from 19:00 to 07:00 by the screen's own
// clock. `?theme=night` or `?theme=day` forces one, for checking a layout.

export type Theme = 'light' | 'dark';

export function themeFor(now: Date, search: string): Theme {
  const forced = new URLSearchParams(search).get('theme');
  if (forced === 'night') return 'dark';
  if (forced === 'day') return 'light';
  if (forced !== null) throw new Error(`?theme must be day or night, not "${forced}"`);
  const h = now.getHours();
  return h >= 19 || h < 7 ? 'dark' : 'light';
}

export function applyTheme(now: Date, search: string): void {
  document.documentElement.dataset['theme'] = themeFor(now, search);
}

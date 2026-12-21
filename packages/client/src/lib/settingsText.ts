import type { ScreenUseStatus } from '@patch/wire';
import type { SliderControl } from '@patch/wire/audio';
import { VOICE_MATCH_LEVELS } from '@patch/wire';

/** A dotted path's number in a JSON document, or undefined. */
export function numberAt(doc: unknown, key: string): number | undefined {
  let at = doc;
  for (const part of key.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'number' ? at : undefined;
}

/** Only what limits the host is said; a host with full reach has no sub-line. */
export function reachLine(screen: ScreenUseStatus): string | undefined {
  if (screen.reach === 'none') return 'No screen available';
  if (screen.reach === 'controls' && screen.blocked?.permission !== 'screen-recording') {
    return 'App controls only. Screenshots need a display.';
  }
  return undefined;
}

/** A slider's value as Settings shows it: `0.7`, `0.95×`. */
export function sliderText(c: SliderControl, n: number): string {
  if (n === c.min && c.minLabel !== undefined) return c.minLabel;
  return `${Math.round(n * 100) / 100}${c.suffix ?? ''}`;
}

export type MatchLevel = keyof typeof VOICE_MATCH_LEVELS;
export const MATCH_LEVELS = Object.keys(VOICE_MATCH_LEVELS) as MatchLevel[];

/** The level a stored threshold reads as: the nearest of the three. */
export function matchLevelOf(threshold: number): MatchLevel {
  return MATCH_LEVELS.reduce((best, l) =>
    Math.abs(VOICE_MATCH_LEVELS[l] - threshold) < Math.abs(VOICE_MATCH_LEVELS[best] - threshold)
      ? l
      : best,
  );
}

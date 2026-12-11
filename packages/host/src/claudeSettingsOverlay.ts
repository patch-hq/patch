// The shared Claude Code settings on this host (spec/02 § Provider settings): the
// account's text is laid over `settings.json` one top-level key at a time. A key
// the account sets is written; a key it set before and no longer does is
// removed; a key only this host's file holds is never touched.

import { readClaudeSettingsJson, writeClaudeSettingsJson } from './claudeSettings.js';

function objectOf(text: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('it must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Lay `shared` over the file under `claudeHome`; returns the keys the account
 * now manages here, for the next overlay to know what it may remove.
 */
export function overlayClaudeSettings(
  claudeHome: string,
  shared: string,
  managed: readonly string[],
): string[] {
  const want = objectOf(shared);
  const wanted = Object.keys(want);
  const text = readClaudeSettingsJson(claudeHome);
  const have = objectOf(text);
  const next: Record<string, unknown> = { ...have };
  for (const key of managed) if (!(key in want)) delete next[key];
  for (const key of wanted) next[key] = want[key];
  const same = JSON.stringify(next) === JSON.stringify(have);
  if (!same) writeClaudeSettingsJson(claudeHome, `${JSON.stringify(next, null, 2)}\n`);
  return wanted;
}

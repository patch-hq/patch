// Whether a new Claude Code settings text, which every computer lays over its own, makes them run a hook or
// another command they do not run now. Taking one away, or turning it off, does not.

import { isDeepStrictEqual } from 'node:util';
import { isJsonObjectText } from '@patch/wire';
import { isRecord } from './stance.js';

const entries = (value: unknown): unknown[] =>
  isRecord(value) ? Object.entries(value).filter(([, on]) => on !== false) : [value];

/** Each hook group with its event: a group that lost only part of itself may match more than it did. */
const hookGroups = (value: unknown): unknown[] =>
  isRecord(value)
    ? Object.entries(value).flatMap(([event, groups]) =>
        Array.isArray(groups) ? groups.map((group) => [event, group]) : [[event, groups]],
      )
    : [value];

/** The keys of Claude Code's settings.json that run a command, or bring in what does, as the commands they hold. */
const CLAUDE_KEYS: Record<string, (value: unknown) => unknown[]> = {
  hooks: hookGroups,
  disableAllHooks: (value) => (value === true ? [] : ['hooks run']),
  enabledPlugins: entries,
  extraKnownMarketplaces: entries,
  ...Object.fromEntries(
    [
      'apiKeyHelper',
      'awsAuthRefresh',
      'awsCredentialExport',
      'fileSuggestion',
      'gcpAuthRefresh',
      'otelHeadersHelper',
      'proxyAuthHelper',
      'statusLine',
      'subagentStatusLine',
    ].map((key) => [key, (value: unknown) => [value]]),
  ),
};

/** Every command this text has a computer run, under the key it is in. */
function commandsIn(text: string): { key: string; runs: unknown }[] {
  const claude = text.trim() === '' ? {} : (JSON.parse(text) as Record<string, unknown>);
  return Object.entries(CLAUDE_KEYS).flatMap(([key, commands]) =>
    key in claude || key === 'disableAllHooks'
      ? commands(claude[key]).map((runs) => ({ key, runs }))
      : [],
  );
}

/** The keys under which `text` has a computer run what `now` does not. Text the server refuses has none. */
export function newlyRunEverywhere(text: unknown, now: string): string[] {
  if (typeof text !== 'string' || !isJsonObjectText(text)) return [];
  const before = commandsIn(now);
  const added = commandsIn(text).filter(
    (after) => !before.some((had) => isDeepStrictEqual(had, after)),
  );
  return [...new Set(added.map(({ key }) => key))];
}

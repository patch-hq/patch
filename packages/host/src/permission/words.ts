// What a card shows of a request that can carry a secret. The card stays in the chat's transcript, so a secret
// is left out and only its name shown, but never what decides what runs. The hash of what was approved covers
// the value, so what runs is still exactly what was asked for.

import { VALUE_HIDDEN, addressWords, isSecret, type ClaudeMcpTarget } from '@patch/wire';

const SECRET_NAME =
  /secret|token|passw|passphrase|credential|authorization|cookie|(api|private|access)[-_]?key/i;
/** Fields that map names to values any of which may be a secret. */
const NAMED_VALUES = new Set(['headers', 'localStorage']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A request as JSON. A command in it is shown whole. */
export const saidWords = (said: unknown): string =>
  JSON.stringify(
    said,
    function (this: unknown, key, v: unknown) {
      if (NAMED_VALUES.has(key) && isRecord(v)) {
        return Object.fromEntries(Object.keys(v).map((name) => [name, VALUE_HIDDEN]));
      }
      if (typeof v !== 'string' || key === 'command') return v;
      // A cookie or a stored item: `{ name, value }`.
      const isNamedValue = key === 'value' && isRecord(this) && typeof this['name'] === 'string';
      return isNamedValue || SECRET_NAME.test(key) ? VALUE_HIDDEN : addressWords(v);
    },
    2,
  );

/** Words, paths and options, with no sign that a shell or most interpreters need to read a variable. */
const PLAIN = /^[\w @+=:,./~-]*$/;
/** An option that may be `-e <code>`, unless what follows is a variable's name, as `docker run -e` has it. */
const MAY_GIVE_CODE = /(?:^| )-\w*[eE]\w*(?!\w)(?! [A-Z_][A-Z\d_]*(?:[ =]|$))/;

/** One word as a shell takes it, so that where each argument ends is plain. */
const quoted = (word: string): string =>
  /^[\w@+=:,./~-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** What a saved MCP server runs, as a person reads it before allowing it: everything that decides that. */
export function mcpServerWords(server: ClaudeMcpTarget): { command: string; environment?: string } {
  if ('url' in server) return { command: addressWords(server.url) };
  const words = [server.command, ...server.args];
  const command = words.map(quoted).join(' ');
  const variables = Object.entries(server.env);
  // Code on the card can run what is in any variable, however it spells the name, so then none is hidden.
  const seen = [...words, ...variables.filter(([name, value]) => !isSecret(name, value)).flat()];
  const mayRunThem = seen.some((word) => !PLAIN.test(word)) || MAY_GIVE_CODE.test(seen.join(' '));
  const environment = variables.map(
    ([name, value]) =>
      `${quoted(name)}=${isSecret(name, value) && !mayRunThem ? VALUE_HIDDEN : quoted(value)}`,
  );
  return { command, ...(environment.length > 0 ? { environment: environment.join('\n') } : {}) };
}

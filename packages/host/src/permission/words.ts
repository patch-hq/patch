// What a card shows of a request that can carry a secret. The card stays in the chat's transcript, so a secret
// is left out and only its name shown, but never what decides what runs. The hash of what was approved covers
// the value, so what runs is still exactly what was asked for.

import type { ClaudeMcpTarget } from '@patch/wire';

const HIDDEN = '(value hidden)';

const SECRET_NAME =
  /secret|token|passw|passphrase|credential|authorization|cookie|(api|private|access)[-_]?key/i;
/** Fields that map names to values any of which may be a secret. */
const NAMED_VALUES = new Set(['headers', 'localStorage']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const withoutPassword = (address: string): string =>
  address.replace(/^([^/]*\/\/)[^/\\?#]*@/, `$1${HIDDEN}@`);

/** An address without its password and with its query's names alone. Anything else is returned as it is. */
export function urlWords(said: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(said) || !URL.canParse(said)) return said;
  const { username, password, search, searchParams, hash } = new URL(said);
  if (username + password + search + hash === '') return said;
  const [address, fragment] = said.split('#', 2) as [string, string | undefined];
  const [bare] = address.split('?', 1) as [string];
  const names = [...new Set(searchParams.keys())].map((name) => `${name}=${HIDDEN}`);
  return [
    withoutPassword(bare),
    names.length > 0 ? `?${names.join('&')}` : '',
    fragment !== undefined ? `#${fragment.includes('=') ? HIDDEN : fragment}` : '',
  ].join('');
}

/** A request as JSON. A command in it is shown whole. */
export const saidWords = (said: unknown): string =>
  JSON.stringify(
    said,
    function (this: unknown, key, v: unknown) {
      if (NAMED_VALUES.has(key) && isRecord(v)) {
        return Object.fromEntries(Object.keys(v).map((name) => [name, HIDDEN]));
      }
      if (typeof v !== 'string' || key === 'command') return v;
      // A cookie or a stored item: `{ name, value }`.
      const isNamedValue = key === 'value' && isRecord(this) && typeof this['name'] === 'string';
      return isNamedValue || SECRET_NAME.test(key) ? HIDDEN : urlWords(v);
    },
    2,
  );

const NAMED_AS_SECRET =
  /(^key|secret|token|password|passwd|passphrase|(api|private|access|secret)[-_]?key|credential|authorization|cookie)s?$/i;
/** Letters and digits with nothing in them a shell, a path or an option would need, or a JWT. */
const OPAQUE = /^(?=.*\d)(?=.*[a-z])[\w+=~-]{16,}$|^eyJ[\w-]+\.[\w-]+\.[\w-]*$/i;

/** Hidden only when both its name and its form say it is a secret: in doubt a person sees it. */
const isSecret = (name: string, value: string): boolean =>
  NAMED_AS_SECRET.test(name) && OPAQUE.test(value);

/** One word as a shell takes it, so that where each argument ends is plain. */
const quoted = (word: string): string =>
  /^[\w@%+=:,./~-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** What a saved MCP server runs, as a person reads it before allowing it: everything that decides that. */
export function mcpServerWords(server: ClaudeMcpTarget): { command: string; environment?: string } {
  if ('url' in server) {
    const command = withoutPassword(server.url).replace(
      /([?&])([^=&#]+)=([^&#]*)/g,
      (said: string, before: string, name: string, value: string) =>
        isSecret(name, value) ? `${before}${name}=${HIDDEN}` : said,
    );
    return { command };
  }
  const command = [server.command, ...server.args].map(quoted).join(' ');
  const environment = Object.entries(server.env).map(([name, value]) => {
    // A command that names the variable may run what is in it.
    const hidden = isSecret(name, value) && !command.includes(name);
    return `${quoted(name)}=${hidden ? HIDDEN : quoted(value)}`;
  });
  return { command, ...(environment.length > 0 ? { environment: environment.join('\n') } : {}) };
}

// What a card shows of a request that can carry a secret. The card stays in the chat's transcript, so a value
// that is, or is named like, a secret is left out and only its name shown. The hash of what was approved
// covers the value, so what runs is still exactly what was asked for.

import { basename } from 'node:path';
import type { ClaudeMcpTarget } from '@patch/wire';

const HIDDEN = '(value hidden)';

const SECRET_NAME =
  /secret|token|passw|passphrase|credential|authorization|cookie|(api|private|access)[-_]?key/i;
/** Fields that map names to values any of which may be a secret. */
const NAMED_VALUES = new Set(['env', 'headers', 'localStorage']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An address without its password and with its query's names alone. Anything else is returned as it is. */
export function urlWords(said: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(said) || !URL.canParse(said)) return said;
  const { username, password, search, searchParams, hash } = new URL(said);
  if (username + password + search + hash === '') return said;
  const [address, fragment] = said.split('#', 2) as [string, string | undefined];
  const [bare] = address.split('?', 1) as [string];
  const names = [...new Set(searchParams.keys())].map((name) => `${name}=${HIDDEN}`);
  return [
    bare.replace(/^([^/]*\/\/)[^/]*@/, `$1${HIDDEN}@`),
    names.length > 0 ? `?${names.join('&')}` : '',
    fragment !== undefined ? `#${fragment.includes('=') ? HIDDEN : fragment}` : '',
  ].join('');
}

/** A request as JSON. */
export const saidWords = (said: unknown): string =>
  JSON.stringify(
    said,
    function (this: unknown, key, v: unknown) {
      if (NAMED_VALUES.has(key) && isRecord(v)) {
        return Object.fromEntries(Object.keys(v).map((name) => [name, HIDDEN]));
      }
      if (typeof v !== 'string') return v;
      // A cookie or a stored item: `{ name, value }`.
      const isNamedValue = key === 'value' && isRecord(this) && typeof this['name'] === 'string';
      return isNamedValue || SECRET_NAME.test(key) ? HIDDEN : urlWords(v);
    },
    2,
  );

const HEADER_FLAGS = new Set(['--header', '-H']);
/** To these, `-e` sets a variable. To an interpreter it is code to run, which the person must see. */
const TAKES_ENV_AS_E = new Set(['docker', 'podman']);

/** One argument of a command, given the flag it belongs to. */
function valueWords(flag: string, value: string, command: string): string {
  const named = (separator: string): string => {
    const at = value.indexOf(separator);
    return at < 0 ? value : `${value.slice(0, at).trim()} ${HIDDEN}`;
  };
  if (HEADER_FLAGS.has(flag)) return named(':');
  if (flag === '--env' || (flag === '-e' && TAKES_ENV_AS_E.has(basename(command)))) {
    return named('=');
  }
  if (flag.startsWith('-') && SECRET_NAME.test(flag)) return HIDDEN;
  const assigned = /^([\w.-]+)=/.exec(value);
  return assigned && SECRET_NAME.test(assigned[1]!) ? named('=') : urlWords(value);
}

/** What a saved MCP server runs, as a person reads it before allowing it. */
export function mcpServerWords(server: ClaudeMcpTarget): { command: string; environment?: string } {
  if ('url' in server) return { command: urlWords(server.url) };
  const { command, args, env } = server;
  const shown = args.map((arg, i) => {
    const joined = /^(--[\w-]+)=(.*)$/s.exec(arg);
    if (joined) return `${joined[1]}=${valueWords(joined[1]!, joined[2]!, command)}`;
    return arg.startsWith('-') ? arg : valueWords(args[i - 1] ?? '', arg, command);
  });
  const environment = Object.keys(env).map((name) => `${name} ${HIDDEN}`);
  return {
    command: [command, ...shown].join(' '),
    ...(environment.length > 0 ? { environment: environment.join('\n') } : {}),
  };
}

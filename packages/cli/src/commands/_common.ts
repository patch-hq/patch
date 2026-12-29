// Shared helpers for resource-grouped subcommands.
//
// Every command has the same shape:
//   1. Read CLI flags (incl. --json).
//   2. Build a Transport (UDS-preferred when host is local).
//   3. Make the call.
//   4. On success: emit JSON to stdout if --json, else a human-readable
//      formatting; exit 0.
//   5. On failure: print to stderr and exit non-zero. With --json the
//      stdout is `{"error": "..."}`.

import { createInterface } from 'node:readline';
import { markHidden, type ChatStatusInfo } from '@patch/wire';
import { listChats } from '@patch/wire/control';
import type { Transport } from '../transport/index.js';
import { buildTransport } from '../transport/index.js';
import { loadConfig } from '../config.js';
import { RestError } from '../transport/rest.js';
import { UdsError } from '../transport/uds.js';

export interface CommonOpts {
  json?: boolean;
  /** When true, force REST mode (e.g. `--remote`). */
  remote?: boolean;
}

export function getTransport(opts: CommonOpts = {}): Transport {
  return buildTransport(loadConfig(), opts.remote ? { forceRest: true } : {});
}

/** JSON writes the upper control characters as they are, and some terminals obey them. */
const escapeControls = (json: string): string =>
  json.replace(/[\u007f-\u009f]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);

export function emitJson(value: unknown): void {
  process.stdout.write(escapeControls(JSON.stringify(value, null, 2)) + '\n');
}

/** For a person's terminal. Names and messages in it may be an agent's, so what a terminal would obey is marked. */
export function emitText(line: string): void {
  process.stdout.write(markHidden(line) + '\n');
}

/** Format a top-level error for `--json` and human modes consistently. */
export function fail(opts: CommonOpts, err: unknown, exitCode = 1): never {
  const message = errorMessage(err);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ error: message }) + '\n');
  } else {
    process.stderr.write('[patch] error: ' + markHidden(message) + '\n');
  }
  process.exit(exitCode);
}

/** One validation issue as `path: message`, so a 400 names the field that is wrong. */
function issueLine(issue: unknown): string | undefined {
  const { path, message } = (issue ?? {}) as { path?: unknown; message?: unknown };
  if (typeof message !== 'string') return undefined;
  const where = Array.isArray(path) ? path.join('.') : '';
  return where.length > 0 ? `${where}: ${message}` : message;
}

/**
 * A refusal's own words: `error: message`, or whichever of the two its body carries,
 * then one line per validation issue (`invalid body` alone names nothing).
 */
function saidBy(body: unknown): string | undefined {
  const { error, message, issues } = (body ?? {}) as {
    error?: unknown;
    message?: unknown;
    issues?: unknown;
  };
  const parts = [error, message].filter((p): p is string => typeof p === 'string');
  const said = parts.length > 0 ? parts.join(': ') : undefined;
  const lines = Array.isArray(issues)
    ? issues.map(issueLine).filter((l): l is string => l !== undefined)
    : [];
  if (lines.length === 0) return said;
  return [said ?? 'invalid body', ...lines.map((l) => `  ${l}`)].join('\n');
}

export function errorMessage(err: unknown): string {
  if (err instanceof RestError || err instanceof UdsError) {
    const said = saidBy(err.body);
    if (err instanceof RestError && err.status === 401) {
      const detail = said ?? 'unauthenticated';
      // Heuristic: server uses generic 'unauthenticated' for any 401. Try to
      // distinguish missing vs invalid bearer based on whether we sent one.
      const hadBearer = err.sentBearer === true;
      if (!hadBearer) return 'missing bearer (401) — no credential sent. Run `patch auth login`.';
      return `invalid bearer (401): ${detail}. Token may be revoked or for a different account; re-run \`patch auth login\`.`;
    }
    return said ?? err.message;
  }
  if (err instanceof Error) {
    // fetch failures: enrich with cause code if present.
    const e = err as Error & { cause?: { code?: string } };
    if (err.message === 'fetch failed' && e.cause?.code) {
      return `fetch failed (${e.cause.code})`;
    }
    return err.message;
  }
  return String(err);
}

/**
 * Validate a `--limit` flag value. Every command that accepts `--limit`
 * (history, logs, jobs runs, jobs hooks, hooks tail) MUST route through this so
 * the error contract is identical across the CLI: a non-numeric, zero, or
 * negative value is rejected client-side with the SAME message and a non-zero
 * exit — never silently ignored and never forwarded to the host (which would
 * surface as an opaque 500). NO FALLBACK: a bad limit is a caller error, not a
 * default-to-something situation.
 */
export function parseLimit(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`--limit must be a positive integer (got ${raw})`);
  }
  return n;
}

/**
 * A `<bool>` flag value: exactly `true` or `false`. Anything else (`0`, `no`,
 * `False`) is rejected — reading it as the default would, for `--archived 0`,
 * do the opposite of what was asked.
 */
export function parseBoolFlag(flag: string, raw: string): boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`--${flag} must be true or false (got ${raw})`);
}

/**
 * A secret from its flag, else one line of stdin. Other users of the computer can read a command's
 * arguments, and the shell keeps them.
 */
export async function secretFrom(flag: string | undefined, name: string): Promise<string> {
  if (flag) {
    process.stderr.write(
      `[patch] warning: the ${name} in this command can be read by other users of this computer and is kept by the shell. Leave it out to type it or pipe it in.\n`,
    );
    return flag;
  }
  const input = createInterface({ input: process.stdin, output: process.stderr });
  input.setPrompt(`${name}: `);
  input.prompt();
  for await (const line of input) {
    if (line.trim() !== '') return line.trim();
    break;
  }
  throw new Error(`no ${name} given: type it at the prompt or pipe it in`);
}

/** Asks before what cannot simply be undone. With no terminal to ask on, only `--yes` answers. */
export async function confirmed(
  opts: { yes?: boolean },
  question: () => string | Promise<string>,
): Promise<void> {
  if (opts.yes) return;
  if (!process.stdin.isTTY)
    throw new Error('nothing was changed: with no terminal to ask on, this needs --yes');
  const asked = `${markHidden(await question())} [y/N] `;
  const input = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise<string>((resolve) => {
    input.once('close', () => resolve(''));
    input.question(asked, resolve);
  });
  input.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error('nothing was changed');
}

/** Wrap a command body so all thrown errors become `fail()`. */
export async function run(opts: CommonOpts, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (err) {
    fail(opts, err);
  }
}

/** One of the account's chats as the server lists them (spec/12 § Chat status). */
export interface ChatSummary {
  chatId: string;
  hostId?: string;
  name?: string;
  folder?: string;
  status?: string;
  chatStatus?: ChatStatusInfo;
  pinned?: boolean;
  lastUpdated?: number;
}

/** Refuses a call the host socket only takes from a chat, when the CLI is not running inside one. */
export function requireCallerChat(cmd: string): void {
  if (!process.env['PATCH_CHAT_BEARER']) {
    throw new Error(
      `${cmd} over the host socket needs PATCH_CHAT_BEARER (run it inside a chat), or sign in with patch auth login to use the server`,
    );
  }
}

/**
 * The account-wide chat list, with the server's status for each chat (spec/12 §
 * Chat status): over the host socket the host asks the server, nothing is
 * answered from the host's own view; over REST it is the server's own list.
 * `archived` is `'only'` or `'include'`; any other value is rejected here, not
 * passed on to a 400 that names neither. `unasked`: only what the calling chat is
 * shown without the person being asked, over the host socket.
 */
export async function listAccountChats(
  t: Transport,
  archived?: string,
  { unasked = false }: { unasked?: boolean } = {},
): Promise<{ chats: ChatSummary[] }> {
  if (archived !== undefined && archived !== 'only' && archived !== 'include') {
    throw new Error(`--archived must be 'only' or 'include' (got ${JSON.stringify(archived)})`);
  }
  if (t.kind === 'uds') {
    const scope = archived === undefined ? undefined : archived === 'only' ? 'archived' : 'all';
    return (await t.call(listChats, {
      query: { ...(scope ? { scope } : {}), ...(unasked ? { unasked: 'true' } : {}) },
    })) as { chats: ChatSummary[] };
  }
  return t.get<{ chats: ChatSummary[] }>(
    archived === undefined ? '/api/chats' : `/api/chats?archived=${archived}`,
  );
}

/**
 * What `find` picks from the account's chats. Inside a chat, the chats it is shown without asking are looked in
 * first, so the person is asked to show every chat only when those do not hold the answer.
 */
export async function findInChats<T>(
  t: Transport,
  find: (chats: ChatSummary[]) => T | undefined,
): Promise<T | undefined> {
  if (t.kind === 'uds') {
    const found = find((await listAccountChats(t, 'include', { unasked: true })).chats);
    if (found !== undefined) return found;
  }
  return find((await listAccountChats(t, 'include')).chats);
}

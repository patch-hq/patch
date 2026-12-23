// Every server path the CLI names must be one the host relay carries and one
// the server actually serves. The CLI on a host machine reaches the server only
// through the relay (api-rpc-bridge.ts), so a path outside its allowlist, or one
// the server never had, fails at the user's terminal. This walks the CLI's own
// command sources, so a new command that names a bad path fails here.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateUserKeypair } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { ROUTES } from '../src/caller/routes.js';

const CLI_SRC = join(dirname(fileURLToPath(import.meta.url)), '../../cli/src');

/** Sent before this machine has any credential (sign-in), straight to the server: never via a host. */
const PRE_CREDENTIAL = new Set([
  '/api/auth/account',
  '/api/auth/signin/request',
  '/api/auth/signin/x',
]);

/** Shown to the user as a URL (a job's ingress address); the CLI never calls it. */
const NOT_CALLED = new Set(['/api/webhooks']);

/** Served by a `:backendId` route, so a literal word fills the parameter. */
const SERVED_BY_PARAMETER = new Set(['/api/accounts/claude-code']);

/**
 * Paths the CLI sends through a host that no route opens to a host: account
 * actions, and actions on another host. The server answers each with
 * `needs_person`, which the CLI prints. Listed so that a command which stops
 * working from a host, or starts, is a change someone made on purpose.
 */
const NEEDS_A_PERSON = [
  '/api/accounts/acp/x',
  '/api/accounts/acp/x/order',
  '/api/accounts/acp/x/strategy',
  '/api/accounts/acp/x/x',
  '/api/accounts/acp/x/x/key',
  '/api/accounts/claude-code',
  '/api/accounts/claude-code/signin',
  '/api/accounts/claude-code/signin/complete',
  '/api/accounts/codex/signin',
  '/api/accounts/codex/signin/x',
  '/api/accounts/x',
  '/api/accounts/x/x',
  '/api/accounts/x/x/disconnect',
  '/api/auth/daemon/join/start',
  '/api/auth/revoke',
  '/api/folders/add',
  '/api/folders/remove',
  '/api/hooks/x/disable',
  '/api/hooks/x/enable',
  '/api/hosts/components/install',
  '/api/hosts/components/remove',
  '/api/hosts/rename',
  '/api/hosts/update',
  '/api/providers/keys/x',
  '/api/settings',
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/**
 * Every `/api/...` string or template literal in the CLI, with `${…}` as a
 * placeholder, and whether it is sent through the host relay. A call goes
 * through the relay when its transport is the remote one (`remote: true` /
 * `forceRest`) and no bearer is passed: the nearest transport built before the
 * literal (or, for a helper defined above its caller, the first one after it)
 * decides. `resolveChatId` is transport-generic and is called with the remote
 * one, so its paths count as relayed.
 */
function cliPaths(): { all: string[]; relayed: string[] } {
  const all = new Set<string>();
  const relayed = new Set<string>();
  const marker = /\b(?:getTransport|buildTransport)\(([^)]*)\)|\bserver\(opts\)/g;
  const isRemote = (m: RegExpMatchArray): boolean =>
    m[0].startsWith('server(') || /remote: true|forceRest: true/.test(m[1] ?? '');
  for (const file of sourceFiles(CLI_SRC)) {
    const text = readFileSync(file, 'utf8');
    const markers = [...text.matchAll(marker)];
    for (const m of text.matchAll(/(['`])(\/api\/[^'`\s]*)\1/g)) {
      const path = m[2]!
        .replace(/(?<=[a-z])\$\{[^}]*\}/g, '') // `/history${qs}`: a query suffix, not a segment
        .replace(/\$\{[^}]*\}/g, 'x')
        .split('?')[0]!;
      if (path.endsWith('/') || path === '/api/healthz' || path.startsWith('/api/daemon/healthz'))
        continue; // healthz is public; the daemon one is the host's own
      if (PRE_CREDENTIAL.has(path) || NOT_CALLED.has(path)) continue;
      all.add(path);
      const before = markers.filter((k) => k.index! < m.index!);
      const governing = before.at(-1) ?? markers[0];
      if (file.endsWith('chatId.ts') || (governing && isRemote(governing))) relayed.add(path);
    }
  }
  return { all: [...all].sort(), relayed: [...relayed].sort() };
}

describe('CLI server paths', () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof buildAll>>['app'];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-cli-routes-'));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: generateUserKeypair(() => new Uint8Array(32).fill(7)) });
    const built = await buildAll({
      logger: false,
      registry,
      dataDir: dir,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
      gcalSubscriptions: false,
    });
    app = built.app;
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { all: paths, relayed } = cliPaths();

  it('finds the CLI paths', () => {
    expect(paths.length).toBeGreaterThan(40);
  });

  it('a host is refused exactly the CLI paths that need a person', () => {
    expect(relayed.filter((p) => !hostMayCall(p))).toEqual(NEEDS_A_PERSON);
  });

  it('every CLI path is a route the server serves', () => {
    const patterns = servedPatterns(app.printRoutes({ commonPrefix: false }));
    expect(patterns.length).toBeGreaterThan(100);
    const missing = paths.filter(
      (p) => !SERVED_BY_PARAMETER.has(p) && !patterns.some((re) => re.test(p)),
    );
    expect(missing).toEqual([]);
  });
});

/** Whether the route table opens some route this path reaches to a host (the CLI's literals carry no method). */
function hostMayCall(path: string): boolean {
  return Object.entries(ROUTES).some(
    ([key, access]) =>
      access !== 'public' &&
      (access as readonly string[]).includes('host') &&
      key
        .split(' ')[1]!
        .split('/')
        .map((seg) => (seg.startsWith(':') ? 'x' : seg))
        .join('/') === path,
  );
}

/**
 * The server's own route table (Fastify's printed radix tree, whose children
 * extend their parent's path), as one matcher per route, so a `:hostId`
 * catch-all cannot hide a path the server never had.
 */
function servedPatterns(tree: string): RegExp[] {
  const stack: string[] = [];
  const out: RegExp[] = [];
  for (const line of tree.split('\n')) {
    const m = line.match(/^((?:[│ ]   )*)[├└]── (\S+)(?: \(([^)]*)\))?/u);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack.length = depth;
    stack[depth] = m[2]!;
    if (m[3] === undefined) continue;
    const path = stack.join('').replace(/\/\/+/g, '/');
    const re = path
      .split('/')
      .map((seg) => (seg.startsWith(':') ? 'x' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/');
    out.push(new RegExp(`^${re}$`));
  }
  return out;
}

// `patch hosts *` — hosts as a resource (spec/17 § Hosts and the CLI).
//
// There was no `hosts` command at all, so from the host a person was sitting
// on there was no way to ask what hosts existed, what they were running, or
// to drive any host-scoped control — even though the host's local socket is
// exactly where those controls belong.
//
// Routing follows the spec's split, and it matters:
//   - Controls the HOST owns reach this host over its own local socket, so
//     they work with no round trip through the server (and while the server is
//     unreachable).
//   - Four commands go to the SERVER even when they name this host, because
//     the server owns what they change rather than the host: `add`, `rename`,
//     `remove` and `replace`.
//
// `--host` names another host and forces the REST path, since another
// host is not reachable over this one's socket.

import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import type { AutoJobUsageRow } from '@patch/wire';
import type { CommonOpts } from './_common.js';
import { emitJson, emitText, getTransport, run } from './_common.js';

interface HostsOpts extends CommonOpts {
  host?: string;
}

export interface HostSummary {
  hostId: string;
  hostName: string | null;
  online: boolean;
  defaultModel?: string;
  /** What each automatic AI job has used on this host (`host.host.autoJobUsage`). */
  autoJobUsage?: AutoJobUsageRow[];
}

/**
 * Resolve `--host` against the registry: a host NAME or a `hostId` prefix.
 * An ambiguous or unknown value is an error listing the candidates, rather than
 * a silent pick — acting on the wrong host is the failure this prevents.
 */
export async function resolveHost(opts: HostsOpts): Promise<string> {
  const t = getTransport({ ...opts, remote: true });
  const { hosts } = await t.get<{ hosts: HostSummary[] }>('/api/hosts');
  return pickHost(hosts, opts.host!);
}

/** The matching half of `resolveHost`, on a list already fetched. */
export function pickHost(hosts: HostSummary[], needle: string): string {
  // An empty needle is a prefix of every id; it names no host at all.
  if (needle === '') throw new Error('--host must not be empty');
  // Names are matched exactly first, then ignoring case/surrounding space, so
  // `--host laptop` finds "Laptop" the way a person typing it expects.
  const exact = hosts.filter((h) => h.hostName === needle);
  const folded = needle.trim().toLowerCase();
  const byName =
    exact.length > 0 ? exact : hosts.filter((h) => h.hostName?.trim().toLowerCase() === folded);
  if (byName.length === 1) return byName[0]!.hostId;
  // Several hosts sharing the name is ambiguous; never fall through to ids.
  const byPrefix =
    byName.length > 1 ? [] : hosts.filter((h) => h.hostId.toLowerCase().startsWith(folded));
  if (byPrefix.length === 1) return byPrefix[0]!.hostId;
  const candidates = (byName.length > 1 ? byName : byPrefix)
    .map((h) => `${h.hostId}${h.hostName ? ` (${h.hostName})` : ''}`)
    .join(', ');
  throw new Error(
    candidates.length > 0
      ? `--host "${needle}" is ambiguous — candidates: ${candidates}`
      : `--host "${needle}" matches no registered host (known: ${hosts
          .map((h) => h.hostName ?? h.hostId)
          .join(', ')})`,
  );
}

/**
 * Where a host-owned control should go. With no `--host` it is this host,
 * over its local socket. With `--host` it is another host, so it must route
 * through the server.
 */
async function hostRoute(
  opts: HostsOpts,
  udsPath: string,
  restPath: (hostId: string) => string,
): Promise<{ t: ReturnType<typeof getTransport>; path: string; hostId: string | undefined }> {
  if (opts.host === undefined) {
    const t = getTransport(opts);
    return { t, path: t.kind === 'uds' ? udsPath : restPath(''), hostId: undefined };
  }
  const hostId = await resolveHost(opts);
  return { t: getTransport({ ...opts, remote: true }), path: restPath(hostId), hostId };
}

/** A remote call names its machine in the body; a local one needs no id. */
export function withHost<T extends object>(
  body: T,
  hostId: string | undefined,
): T | (T & { hostId: string }) {
  return hostId === undefined ? body : { ...body, hostId };
}

export function registerHostsCommands(program: Command): void {
  const hosts = program.command('hosts').description('Hosts this account runs on');

  hosts
    .command('list')
    .description('Every registered host: name, status, version')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport({ ...opts, remote: true });
        const res = await t.get<{ hosts: HostSummary[] }>('/api/hosts');
        if (opts.json) {
          emitJson(res);
          return;
        }
        for (const h of res.hosts) {
          // A host that has never reported has no name — say so rather than
          // printing an id dressed up as one.
          const name = h.hostName ?? `${h.hostId} (no report yet)`;
          emitText(`${h.online ? '●' : '○'} ${name}  ${h.hostId}`);
        }
      });
    });

  hosts
    .command('get')
    .description('One host: platform, backends, components')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(opts, '/host', () => '/api/hosts');
        const res = await t.get<unknown>(path);
        if (hostId === undefined || t.kind === 'uds') {
          emitJson(res);
          return;
        }
        // The server lists every machine; --host names one, so return that one.
        const match = (res as { hosts: HostSummary[] }).hosts.find((h) => h.hostId === hostId);
        if (!match) throw new Error(`machine ${hostId} is not in the server's host list`);
        emitJson(match);
      });
    });

  const folders = hosts.command('folders').description("That host's project-folder registry");

  folders
    .command('list', { isDefault: true })
    .description('List the project roots')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path } = await hostRoute(opts, '/folders', () => '/api/folders');
        emitJson(await t.get<unknown>(path));
      });
    });

  folders
    .command('add <path>')
    .description('Designate a project root on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (folderPath: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(opts, '/folders/add', () => '/api/folders/add');
        emitJson(await t.post<unknown>(path, withHost({ path: folderPath }, hostId)));
      });
    });

  folders
    .command('remove <path>')
    .description('Drop a designated project root')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (folderPath: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(opts, '/folders/remove', () => '/api/folders/remove');
        emitJson(await t.post<unknown>(path, withHost({ path: folderPath }, hostId)));
      });
    });

  hosts
    .command('backends')
    .description("Each backend's version and that host's view of the shared accounts")
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path } = await hostRoute(
          opts,
          '/backends',
          (id) => `/api/hosts/backends?hostId=${encodeURIComponent(id)}`,
        );
        emitJson(await t.get<unknown>(path));
      });
    });

  hosts
    .command('models')
    .description("That host's model catalogue across its backends")
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path } = await hostRoute(
          opts,
          '/models',
          (id) => `/api/models?hostId=${encodeURIComponent(id)}`,
        );
        emitJson(await t.get<unknown>(path));
      });
    });

  hosts
    .command('install <component>')
    .description('Install an optional component on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (component: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(
          opts,
          '/components/install',
          () => '/api/hosts/components/install',
        );
        emitJson(await t.post<unknown>(path, withHost({ componentId: component }, hostId)));
      });
    });

  hosts
    .command('uninstall <component>')
    .description('Delete an installed component from that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (component: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(
          opts,
          '/components/remove',
          () => '/api/hosts/components/remove',
        );
        emitJson(await t.post<unknown>(path, withHost({ componentId: component }, hostId)));
      });
    });

  const claudeSettings = hosts
    .command('claude-settings')
    .description("That host's Claude Code settings.json and memory entries");

  claudeSettings
    .command('get', { isDefault: true })
    .description('Show settings.json text and memory entries')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path } = await hostRoute(
          opts,
          '/claude-settings',
          (id) => `/api/hosts/claude-settings?hostId=${encodeURIComponent(id)}`,
        );
        emitJson(await t.get<unknown>(path));
      });
    });

  claudeSettings
    .command('set <file>')
    .description("Replace that host's settings.json from a file")
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (file: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(
          opts,
          '/claude-settings',
          () => '/api/hosts/claude-settings',
        );
        emitJson(
          await t.post<unknown>(path, withHost({ text: readFileSync(file, 'utf8') }, hostId)),
        );
      });
    });

  const memory = hosts.command('memory').description("That host's Claude Code memory entries");

  memory
    .command('remove <project> <file>')
    .description('Delete one memory entry')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (project: string, file: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(
          opts,
          '/claude-settings/memory/delete',
          () => '/api/hosts/claude-settings/memory/delete',
        );
        emitJson(await t.post<unknown>(path, withHost({ project, file }, hostId)));
      });
    });

  hosts
    .command('update')
    .description('Apply an available host update on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { t, path, hostId } = await hostRoute(opts, '/update', () => '/api/hosts/update');
        emitJson(await t.post<unknown>(path, withHost({}, hostId)));
      });
    });

  // --- Server-owned, even when they name this host ----------------------

  hosts
    .command('add')
    .description('Mint a registration code for a new host, with the install command')
    .option('--os <os>', 'target operating system for the install command (macos|linux)', 'macos')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts & { os: string }) => {
      await run(opts, async () => {
        const t = getTransport({ ...opts, remote: true });
        let code: { code: string; expiresAt: number };
        try {
          code = await t.post<{ code: string; expiresAt: number }>(
            '/api/auth/daemon/pair/start',
            {},
          );
        } catch (err) {
          // On a host machine the CLI always goes through the host, and the
          // server refuses to relay pairing. Say where to do it instead.
          if (err instanceof Error && err.message.includes('path_not_relayable')) {
            throw new Error(
              'hosts add cannot run from a host machine, because a host cannot mint registration codes. ' +
                'Add a machine from the Patch app: Settings → Hosts → Add host.',
            );
          }
          throw err;
        }
        // The install command comes from the SERVER — never composed here out of
        // this CLI's idea of the server's address or of how a build is named.
        const install = await t.get<{ command: string; version: string }>(
          `/api/daemon/install-command?os=${encodeURIComponent(opts.os)}`,
        );
        if (opts.json) {
          emitJson({ ...code, install });
          return;
        }
        emitText(`code: ${code.code}`);
        emitText(`run on the new host: ${install.command}`);
      });
    });

  hosts
    .command('rename <name>')
    .description('Rename a host (server-owned)')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (name: string, opts: HostsOpts) => {
      await run(opts, async () => {
        if (name.trim().length === 0) throw new Error('a host name cannot be empty');
        const t = getTransport({ ...opts, remote: true });
        const hostId = opts.host !== undefined ? await resolveHost(opts) : undefined;
        emitJson(
          await t.post<unknown>('/api/hosts/rename', {
            hostName: name,
            ...(hostId ? { hostId } : {}),
          }),
        );
      });
    });

  hosts
    .command('remove')
    .description('Revoke a host (requires --host)')
    .requiredOption('--host <h>', 'host name or hostId prefix — never defaulted')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        // `--host` is REQUIRED here: an irreversible revocation must never be
        // aimed at a host by default (spec/17 § Hosts and the CLI).
        const hostId = await resolveHost(opts);
        const t = getTransport({ ...opts, remote: true });
        try {
          emitJson(await t.post<unknown>('/api/auth/revoke', { id: hostId }));
        } catch (err) {
          // Revocation is deliberately not relayable through a host, and the
          // CLI runs on a host — so say where it can be done.
          if (isNotRelayable(err)) {
            throw new Error(
              'a host cannot revoke machines. Remove it in the Patch app: Settings → Hosts → Remove.',
            );
          }
          throw err;
        }
      });
    });

  hosts
    .command('replace')
    .description(
      'A new host takes over every chat of an old one, then the old host is removed (spec/11 § Replacing a host)',
    )
    .requiredOption('--host <h>', 'the host being replaced — never defaulted')
    .requiredOption('--with <h>', 'the host that takes over its chats')
    .option('--plan', 'only show what would move and which folders the new host lacks')
    .option(
      '--without-folder <path>',
      'go ahead though the new host lacks this folder (repeatable)',
      (value: string, prev: string[] = []) => [...prev, value],
    )
    .option('--json', 'JSON output')
    .action(
      async (opts: HostsOpts & { with: string; plan?: boolean; withoutFolder?: string[] }) => {
        await run(opts, async () => {
          const t = getTransport({ ...opts, remote: true });
          const { hosts: known } = await t.get<{ hosts: HostSummary[] }>('/api/hosts');
          const from = pickHost(known, opts.host!);
          const to = pickHost(known, opts.with);
          const plan = await t.get<ReplacePlan>(
            `/api/hosts/${encodeURIComponent(from)}/replace?with=${encodeURIComponent(to)}`,
          );
          if (opts.plan) {
            if (opts.json) return emitJson(plan);
            for (const line of describeReplacePlan(plan)) emitText(line);
            return;
          }
          const result = await t.post<unknown>(`/api/hosts/${encodeURIComponent(from)}/replace`, {
            with: to,
            withoutFolders: opts.withoutFolder ?? [],
          });
          if (opts.json) return emitJson(result);
          const { moved } = result as { moved: number };
          emitText(`${plan.to.name} took over ${moved} chats; ${plan.from.name} is removed.`);
        });
      },
    );
}

export interface ReplacePlan {
  from: { hostId: string; name: string };
  to: { hostId: string; name: string };
  chats: number;
  folders: Array<{ folder: string; chats: number; present: boolean }>;
  missing: string[];
  sessions: Array<{ provider: string; path: string; chats: number }>;
  assumedHome: string;
  jobs: Array<{ jobId: string; name: string }>;
}

/** The plan as lines a person reads: what moves, what to carry, what is missing. */
export function describeReplacePlan(plan: ReplacePlan): string[] {
  const lines = [`${plan.to.name} takes over ${plan.chats} chats from ${plan.from.name}.`, ''];
  lines.push('Folders (carry each to the same path):');
  for (const f of plan.folders) {
    lines.push(`  ${f.present ? '✓' : '✗ missing'}  ${f.folder}  (${f.chats} chats)`);
  }
  if (plan.sessions.length > 0) {
    lines.push('', 'Provider session files (carry unchanged, to the same path):');
    for (const s of plan.sessions) lines.push(`  ${s.provider}: ${s.path}  (${s.chats} chats)`);
    lines.push(`  These assume ${plan.from.name} keeps Patch in ${plan.assumedHome}.`);
  }
  if (plan.jobs.length > 0) {
    lines.push('', `Jobs that move to ${plan.to.name}:`);
    for (const j of plan.jobs) lines.push(`  ${j.name}`);
  }
  if (plan.missing.length > 0) {
    lines.push(
      '',
      `To go ahead without the missing folders, add --without-folder for each of them.`,
    );
  }
  return lines;
}

export function isNotRelayable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const body = (err as { body?: unknown }).body;
  return (
    err.message.includes('path_not_relayable') ||
    (body !== undefined && JSON.stringify(body).includes('path_not_relayable'))
  );
}

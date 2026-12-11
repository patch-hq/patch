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
//   - Three commands go to the SERVER even when they name this host, because
//     the server owns what they change rather than the host: `add`, `rename`
//     and `remove`.
//
// `--host` names another host and forces the REST path, since another
// host is not reachable over this one's socket.

import { Command } from 'commander';
import { pickHost } from '@patch/wire';
import type { CommonOpts } from './_common.js';
import {
  backends,
  componentInstall,
  componentRemove,
  foldersList,
  foldersAdd,
  foldersRemove,
  hostDescribe,
  hostUpdate,
  models,
} from '@patch/wire/control';
import type { Transport } from '../transport/index.js';
import { emitJson, emitText, getTransport, run } from './_common.js';

interface HostsOpts extends CommonOpts {
  host?: string;
}

export interface HostSummary {
  hostId: string;
  hostName: string | null;
  online: boolean;
  defaultModel?: string;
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

/**
 * A host-owned control. With no `--host` it is this host, over its local socket
 * (`onSocket`). With `--host` it is another host, so it goes through the server,
 * which `server` describes: a path, and a body when the call is a POST.
 */
async function onHost(
  opts: HostsOpts,
  onSocket: (t: Transport) => Promise<unknown>,
  server: (hostId: string) => { path: string; body?: object },
): Promise<{ t: Transport; hostId: string | undefined; res: unknown }> {
  const hostId = opts.host === undefined ? undefined : await resolveHost(opts);
  const t = getTransport(hostId === undefined ? opts : { ...opts, remote: true });
  if (t.kind === 'uds') return { t, hostId, res: await onSocket(t) };
  const { path, body } = server(hostId ?? '');
  const res =
    body === undefined
      ? await t.get<unknown>(path)
      : await t.post<unknown>(path, withHost(body, hostId));
  return { t, hostId, res };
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
        const { t, hostId, res } = await onHost(
          opts,
          (t) => t.call(hostDescribe, {}),
          () => ({ path: '/api/hosts' }),
        );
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
        const { res } = await onHost(
          opts,
          (t) => t.call(foldersList, {}),
          () => ({ path: '/api/folders' }),
        );
        emitJson(res);
      });
    });

  folders
    .command('add <path>')
    .description('Designate a project root on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (folderPath: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(foldersAdd, { body: { path: folderPath } }),
          () => ({ path: '/api/folders/add', body: { path: folderPath } }),
        );
        emitJson(res);
      });
    });

  folders
    .command('remove <path>')
    .description('Drop a designated project root')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (folderPath: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(foldersRemove, { body: { path: folderPath } }),
          () => ({ path: '/api/folders/remove', body: { path: folderPath } }),
        );
        emitJson(res);
      });
    });

  hosts
    .command('backends')
    .description("Each backend's version and that host's view of the shared accounts")
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(backends, {}),
          (id) => ({ path: `/api/hosts/backends?hostId=${encodeURIComponent(id)}` }),
        );
        emitJson(res);
      });
    });

  hosts
    .command('models')
    .description("That host's model catalogue across its backends")
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(models, {}),
          (id) => ({ path: `/api/models?hostId=${encodeURIComponent(id)}` }),
        );
        emitJson(res);
      });
    });

  hosts
    .command('install <component>')
    .description('Install an optional component on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (component: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(componentInstall, { body: { componentId: component } }),
          () => ({ path: '/api/hosts/components/install', body: { componentId: component } }),
        );
        emitJson(res);
      });
    });

  hosts
    .command('uninstall <component>')
    .description('Delete an installed component from that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (component: string, opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(componentRemove, { body: { componentId: component } }),
          () => ({ path: '/api/hosts/components/remove', body: { componentId: component } }),
        );
        emitJson(res);
      });
    });

  hosts
    .command('update')
    .description('Apply an available host update on that host')
    .option('--host <h>', 'host name or hostId prefix (default: this host)')
    .option('--json', 'JSON output')
    .action(async (opts: HostsOpts) => {
      await run(opts, async () => {
        const { res } = await onHost(
          opts,
          (t) => t.call(hostUpdate, { body: {} }),
          () => ({ path: '/api/hosts/update', body: {} }),
        );
        emitJson(res);
      });
    });

  // --- Server-owned, even when they name this host ----------------------

  hosts
    .command('add')
    .description('Mint a registration code for a new host, with the install command')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        // Same route the app's Add host uses; the server composes the install
        // command, so it is never built here. A host's CLI relays it.
        const t = getTransport({ ...opts, remote: true });
        const join = await t.post<{
          code: string;
          expiresAt: number;
          via: string;
          command: string;
        }>('/api/auth/daemon/join/start', {});
        if (opts.json) {
          emitJson(join);
          return;
        }
        emitText(`code: ${join.code}`);
        emitText(`run on the new host: ${join.command}`);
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
}

export function isNotRelayable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const body = (err as { body?: unknown }).body;
  return (
    err.message.includes('path_not_relayable') ||
    (body !== undefined && JSON.stringify(body).includes('path_not_relayable'))
  );
}

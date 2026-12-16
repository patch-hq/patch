// `patch logs` — tail the host log over WS.
//
// Host publishes server events on /ws; we open a WS, print everything
// we receive, until SIGINT or `--limit`. JSON mode emits one event per
// line.

import { Command } from 'commander';
import { deviceLog } from '@patch/wire/control';
import type { CommonOpts } from './_common.js';
import { emitJson, emitText, fail, getTransport, parseLimit, run } from './_common.js';
import { resolveHost } from './hosts.js';
import { loadConfig } from '../config.js';
import { bearerToken, cliDevice } from '../auth.js';
import { PatchWsClient } from '../transport/ws.js';
import { UdsClient } from '../transport/uds.js';

export function registerLogsCommands(program: Command): void {
  const logs = program
    .command('logs')
    .description('Tail host/server events over /ws')
    .option('--json', 'JSON output')
    .option('--limit <n>', 'exit after N events')
    .option('--server <url>', 'override server URL')
    .option('--host <h>', "print that host's daemon.log instead (name or hostId prefix)")
    .option('--lines <n>', 'with --host: last N lines (default 200)')
    .action(
      async (
        opts: CommonOpts & { limit?: string; server?: string; host?: string; lines?: string },
      ) => {
        await run(opts, async () => {
          if (opts.host !== undefined) {
            await printRemoteDaemonLog(opts, opts.host, opts.lines);
            return;
          }
          const config = loadConfig();
          const url = wsUrl(opts.server ?? config.serverUrl);
          const limit =
            opts.limit !== undefined ? parseLimit(opts.limit) : Number.POSITIVE_INFINITY;
          // A machine with a host is the host's: the events come relayed over its
          // socket and link, so there is no credential to hold or expire. An
          // explicit --server is a different server, which needs its own.
          if (
            opts.server === undefined &&
            config.hostSocket !== null &&
            config.daemonLocalKey !== null
          ) {
            await tailThroughHost(opts, config.hostSocket, config.daemonLocalKey, limit);
            return;
          }
          let bearer: string | null = null;
          try {
            bearer = bearerToken();
          } catch {
            fail(
              opts,
              new Error(
                'not authenticated: no host on this host and no credential — run `patch auth login`',
              ),
            );
          }
          const ws = new PatchWsClient({
            url,
            bearer,
            clientType: 'surface-cli',
            clientVersion: '0.0.0',
            ...cliDevice(),
            noAutoReconnect: true,
          });
          const eventTypes = [
            'chat.spawned',
            'chat.message',
            'chat.tool_call',
            'chat.tool_result',
            'chat.state',
            'chat.stopped',
            'chat.error',
            'host.online',
            'host.offline',
            'notify',
          ] as const;
          await tailEvents(ws, eventTypes, limit, (event) => {
            if (opts.json) emitJson(event);
            else emitText(`${event.type} ${JSON.stringify(event)}`);
          });
        });
      },
    );

  logs
    .command('pull')
    .description("Save a paired phone or desktop's developer log on this computer")
    .requiredOption('--device <name>', "the device's name, as in Settings → Linked devices")
    .option('--since <window>', 'how far back: 30m, 2h, 7d (default: everything kept)')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts & { device: string; since?: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const saved = await t.call(deviceLog, {
          body: { device: opts.device, ...(opts.since !== undefined ? { since: opts.since } : {}) },
        });
        if (opts.json) emitJson(saved);
        else emitText(`${saved.device}: ${saved.lines} lines saved to ${saved.path}`);
      });
    });
}

/** Tail the account's events through this host (`/server-events`). */
async function tailThroughHost(
  opts: CommonOpts,
  socketPath: string,
  localKey: string,
  limit: number,
): Promise<void> {
  const uds = new UdsClient({ socketPath, localKey });
  const ac = new AbortController();
  process.on('SIGINT', () => ac.abort());
  let count = 0;
  let failure: string | null = null;
  await uds.stream(
    '/server-events',
    (line) => {
      const event = line as { type?: string; message?: string };
      if (event.type === 'stream.error') {
        failure = event.message ?? 'event stream ended';
        return false;
      }
      count++;
      if (opts.json) emitJson(event);
      else emitText(`${event.type} ${JSON.stringify(event)}`);
      return count < limit;
    },
    ac.signal,
  );
  if (failure !== null) throw new Error(`event stream through the host failed: ${failure}`);
}

/** Read another host's daemon.log through the server. */
async function printRemoteDaemonLog(
  opts: CommonOpts,
  host: string,
  linesRaw: string | undefined,
): Promise<void> {
  const lines = linesRaw === undefined ? 200 : parseLimit(linesRaw);
  const hostId = await resolveHost({ ...opts, host });
  const t = getTransport({ ...opts, remote: true });
  const log = await t.get<{ hostId: string; path: string; lines: string[] }>(
    `/api/hosts/${encodeURIComponent(hostId)}/log?lines=${lines}`,
  );
  if (opts.json) emitJson(log);
  else emitText(log.lines.join('\n'));
}

function wsUrl(httpUrl: string): string {
  const u = new URL('/ws', httpUrl);
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:') u.protocol = 'ws:';
  return u.toString();
}

/** What `tailEvents` needs of the socket client. */
export interface TailSocket {
  on(type: string, cb: (event: { type: string }) => void): unknown;
  onState(cb: (s: string) => void): unknown;
  connect(): Promise<unknown>;
  close(): Promise<unknown>;
}

/**
 * Print events until `limit` have come, or Ctrl-C. The socket does not
 * reconnect, so a drop ends the tail as a failure: before, the wait simply
 * never settled, the event loop drained, and the command exited 0 with
 * nothing said.
 */
export function tailEvents(
  ws: TailSocket,
  eventTypes: readonly string[],
  limit: number,
  print: (event: { type: string }) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let count = 0;
    let ending = false;
    let connected = false;
    const end = (): void => {
      if (ending) return;
      ending = true;
      ws.close().then(() => resolve(), reject);
    };
    for (const t of eventTypes) {
      ws.on(t, (event) => {
        if (ending) return;
        count++;
        print(event);
        if (count >= limit) end();
      });
    }
    ws.onState((state) => {
      if (state === 'connected') connected = true;
      if (state === 'offline' && connected && !ending) {
        ending = true;
        reject(new Error('lost the connection to the server'));
      }
    });
    ws.connect().catch(reject);
    process.once('SIGINT', end);
  });
}

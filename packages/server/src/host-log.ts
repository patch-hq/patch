// A host's daemon log, read through the server (spec/03 § Host files): the one
// reader behind `patch logs --host` and the `patch_host_log` agent tool.

import type { RefuseAway } from './host-away-refusal.js';
import type { Logger } from 'pino';
import {
  HOST_CALLER_ID,
  pickHost,
  type ApprovalRequired,
  type ChatErrorCode,
  type SensitiveRefusal,
  type WireEvent,
} from '@patch/wire';
import type { Roster } from './roster.js';
import type { HostFilesClient } from './host-files-routes.js';
import type { HostLink } from './host-link.js';
import { wordsFor } from './permissions/answer.js';
import type { Permissions } from './permissions/permit.js';
import { readsLogOf } from './permissions/subjects/computers.js';
import type { Registry } from './registry.js';

const DAEMON_LOG = '.patch/logs/daemon.log';
export const HOST_LOG_DEFAULT_LINES = 200;
/** A generous allowance for a pino JSON line, so a tail of N lines is read in one go. */
const BYTES_PER_LINE = 512;
const SURFACE_ID = 'host-log';

export interface HostLogDeps {
  registry: Registry;
  hostLink: Pick<HostLink, 'isOnline'>;
  hostFiles: Pick<HostFilesClient, 'request'>;
  refuseAway: RefuseAway;
}

export type HostLogOutcome =
  | { ok: true; result: { hostId: string; path: string; lines: string[] } }
  | {
      ok: false;
      error: { code: ChatErrorCode; message: string };
      sensitive?: ApprovalRequired | SensitiveRefusal;
    };

const fail = (code: ChatErrorCode, message: string): HostLogOutcome & { ok: false } => ({
  ok: false,
  error: { code, message },
});

/** The last `lines` lines of a registered host's daemon log; an offline host is refused, never guessed at. */
export async function readHostLog(
  deps: HostLogDeps,
  hostId: string,
  lines: number,
  surfaceId = SURFACE_ID,
): Promise<HostLogOutcome> {
  const out = await readHostLogTail(deps, hostId, lines * BYTES_PER_LINE, surfaceId);
  if (!out.ok) return out;
  return { ok: true, result: { ...out.result, lines: out.result.lines.slice(-lines) } };
}

/** The whole lines in the last `tailBytes` bytes of a registered host's daemon log. */
export async function readHostLogTail(
  deps: HostLogDeps,
  hostId: string,
  tailBytes: number,
  surfaceId = SURFACE_ID,
): Promise<HostLogOutcome> {
  if (!deps.registry.isRegisteredHost(hostId)) {
    return fail('host_not_registered', `no host registered with hostId: ${hostId}`);
  }
  if (!deps.hostLink.isOnline(hostId)) {
    return fail('daemon_unavailable', deps.refuseAway(hostId).message);
  }
  const label = deps.registry.hostLabel(hostId);
  const home = await deps.hostFiles.request(hostId, surfaceId, { op: 'list' });
  if (home === 'timeout') return fail('daemon_unavailable', `${label} did not answer in time`);
  if (!home.ok || home.path === undefined) {
    return fail('sdk_error', home.error?.message ?? `${label} did not say where its home is`);
  }
  const path = `${home.path.replace(/\/$/, '')}/${DAEMON_LOG}`;
  const read = await deps.hostFiles.request(hostId, surfaceId, { op: 'tail', path, tailBytes });
  if (read === 'timeout') return fail('daemon_unavailable', `${label} did not answer in time`);
  if (!read.ok) return fail('sdk_error', read.error?.message ?? `${label} could not read its log`);
  const all = (read.content ?? '').split('\n');
  if (all[all.length - 1] === '') all.pop();
  return { ok: true, result: { hostId, path, lines: all } };
}

export interface HostLogRelayDeps extends HostLogDeps {
  logger: Logger;
  hostLink: Pick<HostLink, 'isOnline' | 'onEvent' | 'sendTo'>;
  roster: Pick<Roster, 'get'>;
  permissions: Pick<Permissions, 'permit'>;
}

/**
 * Answers `patch.host_log.request`: the host is named, or found as the owner of a chat.
 * A person at a host reads any host's log, and an agent its own in an ordinary turn; for any other it has to be allowed.
 */
export function attachHostLogRelay(deps: HostLogRelayDeps): () => void {
  async function answer(
    request: Extract<WireEvent, { type: 'patch.host_log.request' }>,
    from: string,
  ): Promise<HostLogOutcome> {
    if ((request.host === undefined) === (request.chatId === undefined)) {
      return fail('invalid_frame', 'name either a host or a chat, not both and not neither');
    }
    let hostId: string;
    if (request.chatId !== undefined) {
      const row = await deps.roster.get(request.chatId);
      if (!row) return fail('chat_not_found', `no such chat: ${request.chatId}`);
      hostId = row.hostId;
    } else {
      try {
        hostId = pickHost(deps.registry.namedHosts(), request.host!);
      } catch (err) {
        return fail('host_not_registered', (err as Error).message);
      }
    }
    const lines = request.lines ?? HOST_LOG_DEFAULT_LINES;
    const { sourceChatId: chatId, approvalId, restricted } = request;
    if (chatId !== HOST_CALLER_ID) {
      const permission = await deps.permissions.permit({
        asker: { hostId: from, chatId, approvalId, restricted },
        uses: [readsLogOf(hostId)],
        freeInOrdinary: hostId === from,
        runs: { op: request.type, hostId, lines },
      });
      if (!permission.ok) {
        const { refusal } = permission;
        return { ...fail('forbidden', wordsFor(refusal)), sensitive: refusal };
      }
    }
    return readHostLog(deps, hostId, lines);
  }

  return deps.hostLink.onEvent((event, from) => {
    if (event.type !== 'patch.host_log.request' || from === null) return;
    void answer(event, from).then(
      (outcome) =>
        deps.hostLink.sendTo(from, SURFACE_ID, {
          type: 'patch.host_log.response',
          requestId: event.requestId,
          sourceChatId: event.sourceChatId,
          ...outcome,
        }),
      (err) => deps.logger.error({ err, from }, 'patch.host_log.request could not be answered'),
    );
  });
}

// Settings → Computer use (spec/06 § Browser tools). Whether an agent is
// driving a host's browser lives on that host, so this is a read-through:
// ask each online host for its status, or tell one to stop. NO FALLBACK: a host
// that does not answer is reported as such, never as "idle".

import type { HostAwayRefusal, RefuseAway } from './host-away-refusal.js';
import type {
  PatchBrowserUseRequestEvent,
  PatchScreenControlRequestEvent,
  ScreenMode,
  ScreenUseStatus,
} from '@patch/wire';
import type { HostAsks } from './host-asks.js';
import type { HostLink } from './host-link.js';

export const BROWSER_USE_TIMEOUT_MS = 8_000;
const SURFACE_ID = 'browser-use';

export interface HostComputerUse {
  hostId: string;
  name: string | null;
  active: boolean;
  actionLabel?: string;
  since?: number;
  tabs: number;
  lastStoppedAt?: number;
  closed?: number;
  /** Screen control; absent when the host could not check it. */
  screen?: ScreenUseStatus;
  /** What the host could not do or check (a failed screen check, a mode it refused). */
  error?: string;
}

export type HostComputerUseResult =
  | HostComputerUse
  | { hostId: string; name: string | null; error: string };

export interface BrowserUseReader {
  statusAll(): Promise<HostComputerUseResult[]>;
  stop(hostId: string): Promise<HostComputerUse>;
  setScreenMode(hostId: string, mode: ScreenMode): Promise<HostComputerUse>;
  openPermission(hostId: string): Promise<HostComputerUse>;
}

export class HostOfflineError extends Error {
  constructor(readonly refusal: HostAwayRefusal) {
    super(refusal.message);
  }
}

/** A screen action sent to a host that has not reported its Screen control. */
export class NoScreenControlError extends Error {
  constructor(hostId: string) {
    super(`host ${hostId} has not reported screen control`);
  }
}

export function createBrowserUseReader(deps: {
  hostLink: Pick<HostLink, 'onlineHostIds'>;
  hostAsks: HostAsks;
  hostName: (hostId: string) => string | undefined;
  refuseAway: RefuseAway;
}): BrowserUseReader {
  const { hostLink } = deps;
  /** Hosts whose last answer carried `screen`: only they are sent the screen actions. */
  const screenHosts = new Set<string>();
  /** Sends a browser-use or screen-control request; both are answered with `patch.browser_use.response`. */
  const ask = async (
    hostId: string,
    request:
      | Pick<PatchBrowserUseRequestEvent, 'type' | 'action'>
      | Pick<PatchScreenControlRequestEvent, 'type' | 'action' | 'mode'>,
  ): Promise<HostComputerUse> => {
    const asked = await deps.hostAsks.ask({
      peerId: hostId,
      surfaceId: SURFACE_ID,
      timeoutMs: BROWSER_USE_TIMEOUT_MS,
      frame: (requestId) => ({ ...request, requestId }) as PatchBrowserUseRequestEvent,
    });
    if (asked.kind === 'offline') throw new HostOfflineError(deps.refuseAway(hostId));
    if (asked.kind === 'timeout') {
      throw new Error(`host ${hostId} did not answer within ${BROWSER_USE_TIMEOUT_MS / 1000}s`);
    }
    const e = asked.answer;
    if (e.screen) screenHosts.add(hostId);
    else screenHosts.delete(hostId);
    return {
      hostId,
      name: deps.hostName(hostId) ?? null,
      active: e.active,
      tabs: e.tabs,
      ...(e.actionLabel ? { actionLabel: e.actionLabel } : {}),
      ...(e.since !== undefined ? { since: e.since } : {}),
      ...(e.lastStoppedAt !== undefined ? { lastStoppedAt: e.lastStoppedAt } : {}),
      ...(e.closed !== undefined ? { closed: e.closed } : {}),
      ...(e.screen ? { screen: e.screen } : {}),
      ...(e.error ? { error: e.error } : {}),
    };
  };

  /** Refuses a host that is offline or has not reported its Screen control. */
  const screenHost = async (hostId: string): Promise<void> => {
    if (!screenHosts.has(hostId)) {
      await ask(hostId, { type: 'patch.browser_use.request', action: 'status' });
    }
    if (!screenHosts.has(hostId)) throw new NoScreenControlError(hostId);
  };

  return {
    async statusAll() {
      return Promise.all(
        hostLink.onlineHostIds().map(async (id): Promise<HostComputerUseResult> => {
          try {
            return await ask(id, { type: 'patch.browser_use.request', action: 'status' });
          } catch (err) {
            return {
              hostId: id,
              name: deps.hostName(id) ?? null,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );
    },
    async stop(hostId) {
      return ask(hostId, { type: 'patch.browser_use.request', action: 'stop' });
    },
    async setScreenMode(hostId, mode) {
      await screenHost(hostId);
      return ask(hostId, { type: 'patch.screen_control.request', action: 'set-mode', mode });
    },
    async openPermission(hostId) {
      await screenHost(hostId);
      return ask(hostId, { type: 'patch.screen_control.request', action: 'open-permission' });
    },
  };
}

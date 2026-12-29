// presenceStore — connection state to the server WS + host link state.
//
// The amber 'Reconnecting…' banner reads `connection`. The composer reads
// `connection` to decide whether to disable input. Daemon-link state is
// driven by `host.online` / `host.offline` events and shown as a
// per-chat banner per spec/14 ## Offline / error states.

import { useMemo } from 'react';
import { createDeviceStore } from './accountStore.js';
import { errorCopy, type AuthOkHost, type HostAccountEvent, type HostInfoEvent } from '@patch/wire';
import type { LinkState, LinkStatus } from '../connection/connection.js';
import { createSignal } from '../connection/signal.js';
import { platform } from '../platform.js';

/** The route to the server changed: a different kind of network, or one back after none. The first report is a state, not a change. */
export const networkChanged = createSignal<void>();

/** The last route reported: `undefined` before any report, `null` while there is no network. */
let lastRoute: string | null | undefined;

/** The link, or `unauthenticated`: the server refused this surface's credential for good. */
export type ConnectionState = LinkState | 'unauthenticated';

/**
 * One host's report about the shared accounts for a backend (`host.account`,
 * spec/10 § Surface in Settings). The accounts themselves are server-owned and
 * available to every host; this stores only that host's latest validation and
 * usage readings.
 *
 * `seq` counts the reports the surface has seen for this (host, backend) pair.
 * Settings' connect/disconnect resolve on a FRESH report, and a report can
 * legitimately repeat the value it just had (a disconnect the host failed to
 * apply reports `connected: true` again), so the value alone cannot distinguish
 * "answered" from "never answered".
 */
export type HostAccount = Omit<HostAccountEvent, 'type'> & { seq: number };

/** Why the last WebSocket closed — a diagnostics input (spec/12 § Connection diagnostics screen). */
export interface WsCloseInfo {
  code: number;
  reason: string;
  at: number;
}

/** What the surface knows about one registered host (spec/03 § `auth.ok`). */
export interface HostPresence {
  hostId: string;
  online: boolean;
  lastSeenAt: number | null;
  /** The host's last self-description; null until it has reported one. */
  host: Omit<HostInfoEvent, 'type'> | null;
  /** The registry's name for the host, known even before it has reported. */
  registeredName?: string | null;
  /** Per-backend credential state, keyed by backendId. */
  accounts: Record<string, HostAccount>;
  /**
   * That host's folder registry (`folders.list` / `folders.updated`, spec/04 §
   * Folders): its designated project `roots` and the folders `recent` chats ran
   * in. Null until the host has published one — an unreported registry is not
   * an empty one, and Settings says which it is.
   */
  folders: { roots: string[]; recent: string[] } | null;
  /** Why the host dropped off, when the server could tell (`host.offline` reason). */
  offlineReason?: string | null;
  /** When it dropped off (ms), so a busy host can read as offline once it has been gone a while. */
  offlineAt?: number | null;
}

/**
 * The one lookup of the name a host goes by on screen: its own report, else the registered name.
 * Null while the hosts list has not named it; a consumer then shows nothing in its place, never the id.
 */
export function hostNameOf(
  p: { host?: { hostName: string } | null; registeredName?: string | null } | undefined,
): string | null {
  const name = p?.host?.hostName ?? p?.registeredName ?? null;
  return name === '' ? null : name;
}

/** `hostId`'s name, or null until the hosts list has it. */
export const useHostName = (hostId: string): string | null =>
  usePresenceStore((s) => hostNameOf(s.hosts[hostId]));

/** Whether any host is up; `unknown` until the greeting lands, and again while the link is down. */
export type HostLinkState = 'unknown' | 'online' | 'offline';

export function hostLinkState(s: { hostsSeeded: boolean; hostOnline: boolean }): HostLinkState {
  if (!s.hostsSeeded) return 'unknown';
  return s.hostOnline ? 'online' : 'offline';
}

/** Every named host's on-screen name, by host id; a host the list has not named is absent. */
export function useHostNames(): Record<string, string> {
  const hosts = usePresenceStore((s) => s.hosts);
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(hosts).flatMap(([id, h]) => {
          const name = hostNameOf(h);
          return name === null ? [] : [[id, name]];
        }),
      ),
    [hosts],
  );
}

/**
 * One backend's credential state on one host, or `null` when that host has not
 * reported it yet. The ONLY way to ask "is Claude connected?" — the question is
 * meaningless without naming a host, so the answer always takes one.
 */
export function hostAccount(
  hosts: Record<string, HostPresence>,
  hostId: string | null,
  backendId: string,
): HostAccount | null {
  if (hostId === null || hostId === '') return null;
  return hosts[hostId]?.accounts[backendId] ?? null;
}

/**
 * The model a chat spawned on this host takes when the spawn names none — the
 * ACCOUNT's default model, mirrored to the host by the server (spec/04 § Spawn),
 * reported in `host.host` and replayed in the `auth.ok` greeting.
 *
 * `null` until the default has reached that host, in which case a model-less
 * spawn there is an error the host raises (`no_model_catalogue`) rather than
 * something the surface papers over.
 */
export function hostDefaultModel(
  hosts: Record<string, HostPresence>,
  hostId: string | null,
): string | null {
  if (hostId === null || hostId === '') return null;
  return hosts[hostId]?.host?.defaultModel ?? null;
}

interface PresenceState {
  connection: ConnectionState;
  /**
   * Every registered host, keyed by hostId. Seeded from the `auth.ok`
   * greeting so the list is complete — including hosts that are asleep and
   * will never send a `host.online` — then kept live by presence and report
   * frames.
   */
  hosts: Record<string, HostPresence>;
  /**
   * True while ANY host is online — the same rule `/api/daemon/healthz` uses
   * without a hostId (spec/01 § Endpoints). This is an aggregate over
   * `hosts`, not a separate source of truth: per-host banners read `hosts`.
   */
  hostOnline: boolean;
  /**
   * Connection forensics for the diagnostics screen (spec/12 § Connection
   * diagnostics screen). `everConnected` is what separates "this surface has
   * never got a link up" (blocking error screen — there is no app behind it)
   * from "we were connected and dropped" (banner + navigable app), so it must
   * never be inferred from `connection` alone.
   */
  wsUrl: string | null;
  everConnected: boolean;
  /** True once an `auth.ok` greeting has seeded `hosts`; before that `hostOnline` is unknown, not false. */
  hostsSeeded: boolean;
  failedAttempts: number;
  /** A socket was lost before the server greeted it since the link was last up: the server was tried and did not answer. A dropped greeted socket is not one. */
  dialFailed: boolean;
  /** The server announced a restart and has not greeted since. Owned by the connection, written with `connection`. */
  updating: boolean;
  lastClose: WsCloseInfo | null;
  /** ms-epoch of the next scheduled dial; null when none is waiting. */
  nextRetryAt: number | null;
  setNextRetryAt(at: number | null): void;
  /** The server refused this client as too old and it could not update itself; what the person must update. */
  updateNeeded: 'bundle' | 'shell' | 'apk' | null;
  setUpdateNeeded(u: 'bundle' | 'shell' | 'apk' | null): void;
  /** Why the server refused this surface, or null; the sign-in screen says so. */
  authRejected: string | null;
  setAuthRejected(reason: string | null): void;
  /** Whether the device itself has a network, as its OS says. Not whether the server answers. */
  hasInternet: boolean;
  /** The OS's word on the network; `route` names the kind of network, so a report that repeats one is not a change. */
  setHasInternet(on: boolean, route?: string): void;
  /** Account / surface info, populated after `auth.ok`. */
  accountId: string | null;
  surfaceId: string | null;
  /** The wire protocol the server greeted with; null before the first greeting. */
  serverProtocol: number | null;

  /** The one writer of the link: state, updating and dialFailed change together. */
  setConnection(
    s: ConnectionState,
    flags?: Partial<Pick<LinkStatus, 'updating' | 'dialFailed'>>,
  ): void;
  /** Seed the whole roster from the `auth.ok` greeting, replacing what was there. */
  setHosts(hosts: AuthOkHost[]): void;
  /**
   * A host was removed from the account (`host.removed`, or Settings → Hosts →
   * Remove). Drops it and every report cached for it — its credential is
   * revoked, so nothing about it is current any more.
   */
  removeHost(hostId: string): void;
  /** One host's presence changed (`host.online` / `host.offline`). */
  setHostOnline(hostId: string, online: boolean, offlineReason?: string): void;
  /** One host's self-description (`host.host`). */
  setHostReport(report: HostInfoEvent): void;
  /** One backend's credential state on one host (`host.account`). */
  setHostAccount(report: HostAccountEvent): void;
  /** One host's folder registry, replaced whole (`folders.list` / `.updated`). */
  setHostFolders(hostId: string, roots: string[], recent: string[]): void;
  /** A socket reached OPEN: diagnostics only, the server has not greeted it. */
  noteWsOpen(url: string): void;
  /** The server greeted this device: the first greeting makes the surface connected for good. */
  noteGreeted(): void;
  /** A socket closed (or a connect attempt failed): records why, counts it. */
  noteWsClose(info: WsCloseInfo): void;
  setIdentity(accountId: string | null, surfaceId: string | null): void;
  setServerProtocol(protocol: number): void;
}

/**
 * The host a host-scoped action targets when the user has not picked one.
 *
 * No host is special: hosts come and go. A single registered host is
 * unambiguous, and so is a single online one. With several candidates there is
 * no right answer, so this returns null and the caller refuses with a message
 * rather than picking one — sending a host-scoped edit to a guessed host is
 * the exact failure `hostId` was added to the wire to prevent.
 *
 * E1's Hosts UI replaces this with an explicit selection; until then it is the
 * single place that decides, so there is one thing to change.
 */
export function defaultHostId(hosts: Record<string, HostPresence>): string | null {
  const all = Object.values(hosts);
  if (all.length === 1) return (all[0] as HostPresence).hostId;
  // Hosts come and go: with several registered, the one live host is the
  // unambiguous target; two live hosts are a choice, not a guess.
  const online = all.filter((h) => h.online);
  return online.length === 1 ? (online[0] as HostPresence).hostId : null;
}

/**
 * The host to read a catalogue from when nothing else pins one. The model list
 * is Anthropic's, the same from any attached host, so the user never chooses:
 * the default host if unambiguous, else the first online host, else the first
 * known one. Null only when no host has attached at all.
 */
export function catalogueHostId(hosts: Record<string, HostPresence>): string | null {
  const pinned = defaultHostId(hosts);
  if (pinned !== null) return pinned;
  const all = Object.values(hosts).sort((a, b) => a.hostId.localeCompare(b.hostId));
  return (all.find((h) => h.online) ?? all[0])?.hostId ?? null;
}

/** A host row for a hostId the store has not seen described yet. */
function blankHost(hostId: string): HostPresence {
  return {
    hostId,
    online: false,
    lastSeenAt: null,
    host: null,
    accounts: {},
    folders: null,
  };
}

const anyOnline = (hosts: Record<string, HostPresence>): boolean =>
  Object.values(hosts).some((h) => h.online);

export const usePresenceStore = createDeviceStore<PresenceState>(
  'the link to the server is a fact of this device',
  (set) => ({
    connection: 'connecting',
    authRejected: null,
    hosts: {},
    hostOnline: false,
    wsUrl: null,
    everConnected: false,
    hostsSeeded: false,
    failedAttempts: 0,
    dialFailed: false,
    updating: false,
    lastClose: null,
    nextRetryAt: null,
    hasInternet: true,
    setHasInternet(on, route = '') {
      const was = lastRoute;
      lastRoute = on ? route : null;
      set({ hasInternet: on });
      if (on && was !== undefined && was !== route) networkChanged.emit();
    },
    updateNeeded: null,
    setUpdateNeeded(u) {
      set({ updateNeeded: u });
    },
    accountId: null,
    surfaceId: null,
    serverProtocol: null,
    setAuthRejected(reason) {
      set({ authRejected: reason });
    },
    setConnection(s, flags) {
      const link = {
        connection: s,
        updating: flags?.updating ?? false,
        dialFailed: flags?.dialFailed ?? false,
      };
      set(s === 'connected' ? link : { ...link, hostsSeeded: false });
    },
    setHosts(list) {
      const hosts: Record<string, HostPresence> = {};
      for (const h of list) {
        const accounts: Record<string, HostAccount> = {};
        for (const a of h.accounts) accounts[a.backendId] = { ...a, seq: 1 };
        // A registered host always has a name; an empty one is the server's fault and is said, not covered over.
        if (h.host?.hostName === '' || h.registeredName === '') {
          platform().toast.error(errorCopy.title('hostUnnamed'), {
            detail: `Host ${h.hostId} reports an empty name.`,
          });
        }
        hosts[h.hostId] = {
          hostId: h.hostId,
          online: h.online,
          lastSeenAt: h.lastSeenAt,
          host: h.host,
          registeredName: h.registeredName ?? null,
          accounts,
          folders: null,
        };
      }
      set({ hosts, hostOnline: anyOnline(hosts), hostsSeeded: true });
    },
    removeHost(hostId) {
      set((s) => {
        if (!(hostId in s.hosts)) return {};
        const hosts = { ...s.hosts };
        delete hosts[hostId];
        return { hosts, hostOnline: anyOnline(hosts), hostsSeeded: true };
      });
    },
    setHostOnline(hostId, online, offlineReason) {
      set((s) => {
        const prev = s.hosts[hostId] ?? blankHost(hostId);
        const hosts = {
          ...s.hosts,
          [hostId]: {
            ...prev,
            online,
            ...(online
              ? { lastSeenAt: Date.now(), offlineReason: null, offlineAt: null }
              : {
                  offlineReason: offlineReason ?? null,
                  offlineAt: prev.online ? Date.now() : (prev.offlineAt ?? Date.now()),
                }),
          },
        };
        return { hosts, hostOnline: anyOnline(hosts), hostsSeeded: true };
      });
    },
    setHostReport(report) {
      set((s) => {
        // Strip the wire envelope; the store holds the payload.
        const { type: _envelope, ...host } = report;
        void _envelope;
        const prev = s.hosts[report.hostId] ?? blankHost(report.hostId);
        const hosts = { ...s.hosts, [report.hostId]: { ...prev, host } };
        return { hosts };
      });
    },
    setHostAccount(report) {
      set((s) => {
        const { type: _envelope, ...account } = report;
        void _envelope;
        const prev = s.hosts[report.hostId] ?? blankHost(report.hostId);
        const seq = (prev.accounts[report.backendId]?.seq ?? 0) + 1;
        const hosts = {
          ...s.hosts,
          [report.hostId]: {
            ...prev,
            accounts: { ...prev.accounts, [report.backendId]: { ...account, seq } },
          },
        };
        return { hosts };
      });
    },
    setHostFolders(hostId, roots, recent) {
      set((s) => {
        const prev = s.hosts[hostId] ?? blankHost(hostId);
        // Both events carry the COMPLETE registry for ONE host, so it replaces
        // that host's lists outright and leaves every other host's alone.
        return { hosts: { ...s.hosts, [hostId]: { ...prev, folders: { roots, recent } } } };
      });
    },
    noteWsOpen(url) {
      set({ wsUrl: url });
    },
    noteGreeted() {
      set({ everConnected: true, failedAttempts: 0, nextRetryAt: null });
    },
    setNextRetryAt(at) {
      set({ nextRetryAt: at });
    },
    noteWsClose(info) {
      set((s) => ({ lastClose: info, failedAttempts: s.failedAttempts + 1 }));
    },
    setIdentity(accountId, surfaceId) {
      set({ accountId, surfaceId });
    },
    setServerProtocol(serverProtocol) {
      set({ serverProtocol });
    },
  }),
  {
    hosts: {},
    hostOnline: false,
    hostsSeeded: false,
    accountId: null,
    surfaceId: null,
    serverProtocol: null,
  },
);

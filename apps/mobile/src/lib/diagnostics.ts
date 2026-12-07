// Connection diagnostics (spec/12 § Connection diagnostics screen).
//
// "Can't reach the agent" is the most common way patch looks broken on the
// phone, and the causes are indistinguishable from a banner: the handset has no
// data, the server is down, the HOST is down while the server is fine, the
// credential is being rejected, or Settings → Host is pointed at the wrong
// URL. These checks separate them by actually probing — never by restating
// cached UI state.
//
// Deliberately NOT routed through the REST helper: the whole point here is that
// the STATUS is the signal (503 = host offline, 401 = credential rejected),
// which a throw-on-non-2xx client destroys.

import { loadCredential, decodeSurfaceClaims } from './credential';
import { usePresenceStore } from '../stores/presenceStore';
import { apiUrl, getRoute, routeLabel } from '../config';
import { mobileBuildInfo } from './buildInfo';
import { wireCompatStats } from '@patch/wire';

export type CheckStatus = 'pass' | 'fail';
export type CheckId = 'credential' | 'server' | 'agent' | 'websocket' | 'protocol';

export interface DiagnosticCheck {
  id: CheckId;
  label: string;
  status: CheckStatus;
  /** The real evidence — HTTP status, thrown error message, version strings. */
  detail: string;
  /** What the user can do about a failure, in one sentence; absent on a pass. */
  fix?: string;
  /** The failure was a certificate/TLS error, not a plain network one. */
  tls?: boolean;
}

export interface DiagnosticsReport {
  generatedAt: string;
  /** The server this phone talks to, or the relay it goes through. */
  server: string;
  /** `direct`, `relay` or `none` (not paired). */
  route: string;
  wsUrl: string;
  build: string;
  checks: DiagnosticCheck[];
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Certificate/TLS failures as the Android and iOS network stacks word them. */
export function isTlsError(message: string): boolean {
  return /trust anchor|certpath|pkix|certificate|ssl|tls|handshake/i.test(message);
}

const TLS_CAUSES =
  "the phone doesn't trust the server's certificate. Likely causes: the phone's clock is wrong, a Wi-Fi sign-in page is intercepting HTTPS, or a VPN is intercepting HTTPS";

function checkCredential(): DiagnosticCheck {
  const claims = decodeSurfaceClaims();
  if (claims === null) {
    return {
      id: 'credential',
      label: 'Surface credential',
      status: 'fail',
      detail: 'no credential stored, so this phone is not paired',
    };
  }
  return {
    id: 'credential',
    label: 'Surface credential',
    status: 'pass',
    detail: `stored · ${claims.surfaceId} (${claims.surfaceKind})`,
  };
}

async function checkServer(): Promise<DiagnosticCheck> {
  const base = { id: 'server' as const, label: 'Patch server' };
  try {
    const res = await fetch(apiUrl('/api/healthz'));
    if (!res.ok) {
      return { ...base, status: 'fail', detail: `answered HTTP ${res.status}` };
    }
    const body = (await res.json()) as { version?: string; gitSha?: string };
    return {
      ...base,
      status: 'pass',
      detail: `HTTP 200 · version ${body.version ?? '?'} · sha ${body.gitSha ?? '?'}`,
    };
  } catch (err) {
    const message = errText(err);
    if (isTlsError(message)) {
      return {
        ...base,
        status: 'fail',
        tls: true,
        detail: `certificate error: ${message}. The server answered, but ${TLS_CAUSES}`,
      };
    }
    return { ...base, status: 'fail', detail: `unreachable: ${message}` };
  }
}

async function checkAgent(): Promise<DiagnosticCheck> {
  const base = { id: 'agent' as const, label: 'Agent (host) link' };
  const cred = loadCredential();
  if (cred === null) {
    // The probe is authed; without a credential it can only 401, which would
    // read as "credential rejected" and mislead. Say what's actually true.
    return { ...base, status: 'fail', detail: 'not checked, no surface credential to ask with' };
  }
  try {
    const res = await fetch(apiUrl('/api/daemon/healthz'), {
      headers: { authorization: `Bearer ${cred}` },
    });
    if (res.status === 200) {
      return { ...base, status: 'pass', detail: 'agent is connected to the server' };
    }
    if (res.status === 503) {
      return {
        ...base,
        status: 'fail',
        detail: 'the server is running, but no host is connected to it',
      };
    }
    if (res.status === 401) {
      return {
        ...base,
        status: 'fail',
        detail: 'server rejected this surface credential (HTTP 401), re-pair this phone',
      };
    }
    return { ...base, status: 'fail', detail: `unexpected HTTP ${res.status}` };
  } catch (err) {
    return { ...base, status: 'fail', detail: `could not ask the server: ${errText(err)}` };
  }
}

/** One sentence of next step per failing check; the evidence stays in `detail`. */
function fixFor(c: DiagnosticCheck): string | undefined {
  if (c.status === 'pass') return undefined;
  switch (c.id) {
    case 'credential':
      return 'Pair this phone again.';
    case 'server':
      return c.tls === true
        ? 'Fix the certificate or the phone clock, or re-pair against the right address.'
        : 'Check the phone has internet and that the server is running and its address is right.';
    case 'agent':
      return c.detail.includes('401')
        ? 'Pair this phone again.'
        : c.detail.startsWith('not checked')
          ? 'Pair this phone again.'
          : c.detail.includes('no agent')
            ? 'Open Patch on the computer that runs your host, so it starts again.'
            : 'Check the server is running and reachable, then retry.';
    case 'websocket':
      return 'Tap Retry now. If it keeps failing while the server check passes, a proxy, VPN or firewall is blocking live connections.';
    case 'protocol':
      return 'Update this app to the latest version.';
  }
}

/** How long a diagnostics run waits for a dial already in flight to settle. */
export const WS_SETTLE_TIMEOUT_MS = 5_000;

/**
 * The live-connection check must describe the attempt happening NOW, not the
 * one that finished before the user pressed Diagnose: if a dial is in flight,
 * wait (bounded) for it to connect or fail.
 */
function waitForWsToSettle(): Promise<void> {
  const inFlight = (): boolean => {
    const c = usePresenceStore.getState().connection;
    return c === 'connecting' || c === 'reconnecting';
  };
  if (!inFlight()) return Promise.resolve();
  const startAttempts = usePresenceStore.getState().failedAttempts;
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, WS_SETTLE_TIMEOUT_MS);
    const unsubscribe = usePresenceStore.subscribe((st) => {
      if (st.connection === 'connected' || st.failedAttempts > startAttempts) done();
    });
  });
}

function checkWebsocket(): DiagnosticCheck {
  const { connection, wsUrl, failedAttempts, lastClose, everConnected } =
    usePresenceStore.getState();
  const parts = [
    `state ${connection}`,
    `url ${wsUrl ?? '(none)'}`,
    everConnected ? 'has connected this session' : 'never connected this session',
    `failed attempts ${failedAttempts}`,
    lastClose === null
      ? 'no close recorded'
      : `last close ${lastClose.code} ${lastClose.reason === '' ? '(no reason)' : lastClose.reason} at ${new Date(lastClose.at).toISOString()}`,
  ];
  return {
    id: 'websocket',
    label: 'Live connection (WebSocket)',
    status: connection === 'connected' ? 'pass' : 'fail',
    detail: parts.join(' · '),
  };
}

/**
 * What forward compatibility has absorbed on this surface (spec/03 § Forward
 * compatibility). Two different facts, and only one of them is a problem:
 *
 *   - Fields we ignored: the host is newer and sent something this build has
 *     no use for. Harmless, and recorded only so drift is visible rather than
 *     silent.
 *   - Event TYPES we dropped: the host is emitting behaviour this build does
 *     not implement at all. That is a real gap, and the honest thing to tell
 *     the user is to update this surface — so it FAILS the check.
 */
function checkProtocol(): DiagnosticCheck {
  const { unknownTypes, unknownFields, unknownValues, unreadable } = wireCompatStats();
  const types = Object.entries(unknownTypes);
  const fields = Object.entries(unknownFields);
  const values = Object.entries(unknownValues);
  const broken = Object.entries(unreadable);
  const render = (pairs: [string, number][]): string =>
    pairs.map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
  // Messages that could not be read at all: not drift but a real mismatch (or a
  // bug). The one result here that means something is broken now.
  if (broken.length > 0) {
    return {
      id: 'protocol',
      label: 'Wire protocol',
      status: 'fail',
      detail: `messages could not be read (${render(broken)}) — a version out of step, or a bug`,
    };
  }
  // Values a newer build added (a new engine, a new provider): the frame is
  // read, but what it names cannot be used here.
  if (values.length > 0 && types.length === 0) {
    return {
      id: 'protocol',
      label: 'Wire protocol',
      status: 'fail',
      detail: `this surface is behind: it was sent values it does not know (${render(values)}) — update this surface`,
    };
  }
  if (types.length > 0) {
    return {
      id: 'protocol',
      label: 'Wire protocol',
      status: 'fail',
      detail: `this surface is behind the agent: it dropped event types it does not know (${render(types)}) — update this surface`,
    };
  }
  return {
    id: 'protocol',
    label: 'Wire protocol',
    status: 'pass',
    detail:
      fields.length === 0
        ? 'no unknown events or fields seen'
        : `ignored unknown fields from a newer agent (${render(fields)}) — harmless, but this surface is behind`,
  };
}

export async function runDiagnostics(): Promise<DiagnosticsReport> {
  const credential = checkCredential();
  const [server, agent] = await Promise.all([
    checkServer(),
    checkAgent(),
    waitForWsToSettle(),
  ]).then(([a, b]) => [a, b] as const);
  const { wsUrl } = usePresenceStore.getState();
  const build = mobileBuildInfo();
  return {
    generatedAt: new Date().toISOString(),
    server: routeLabel(),
    route: getRoute()?.kind ?? 'none',
    wsUrl: wsUrl ?? '(none)',
    build: `${build.version} · ${build.gitSha ?? '(no sha)'} · built ${build.builtAt ?? '(unknown)'}`,
    checks: [credential, server, agent, checkWebsocket(), checkProtocol()].map((c) => {
      const fix = fixFor(c);
      return fix === undefined ? c : { ...c, fix };
    }),
  };
}

/** Plain-text report for the clipboard — everything needed to report the fault. */
export function formatReport(r: DiagnosticsReport): string {
  return [
    'patch connection diagnostics',
    `generated: ${r.generatedAt}`,
    `server:    ${r.server}`,
    `route:     ${r.route === 'relay' ? 'end-to-end encrypted, through a relay' : r.route}`,
    `ws url:    ${r.wsUrl}`,
    `surface:   ${r.build}`,
    '',
    ...r.checks.flatMap((c) => [
      `[${c.status === 'pass' ? 'OK  ' : 'FAIL'}] ${c.id}: ${c.detail}`,
      ...(c.fix ? [`       fix: ${c.fix}`] : []),
    ]),
  ].join('\n');
}

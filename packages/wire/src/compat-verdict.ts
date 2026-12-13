// One verdict on whether a host and the server can work together (spec/03 § Version verdict).
// The server computes it for each host and sends it on `host.host`; a surface only renders it.

import { z } from 'zod';
import { describeStuckUpdate, type HostReport } from './host-update-status.js';

/**
 * The oldest host build this server can speak to. Raise it in the SAME change
 * that makes a wire frame's new shape mandatory rather than additive.
 */
// 1.1.2200 is the first host whose audio server holds a dropped call's session and
// takes `audio.session_start.resumes` (spec/07 § A dropped call comes back).
// 1.1.2231 is the first host whose `host.settings` carries MCP servers reached over HTTP
// and the voice's tool switches (spec/07 § Voice tools).
// 1.1.2270 is the first host that asks for timers with `timers.request`, with the
// `update` action, and serves the agents' timer tools (spec/16 § Timers and alarms).
export const MIN_SUPPORTED_HOST_VERSION = '1.1.2270';

/** `[major, minor, patch]` of a `major.minor.patch…` version, or null when it is not one. */
export function parseVersion(v: string | null | undefined): [number, number, number] | null {
  const m = v ? /^(\d+)\.(\d+)\.(\d+)/.exec(v) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when `a` is older, 0 when equal, positive when newer; null when either is not a version. */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
}

/** `current` is the version of the side that must change and `required` the oldest it may be. */
export const CompatVerdict = z.discriminatedUnion('state', [
  z.object({ state: z.literal('compatible') }).strict(),
  z
    .object({
      state: z.enum(['too_old', 'too_new']),
      current: z.string().min(1),
      required: z.string().min(1),
      remedy: z.enum(['update_host', 'update_server']),
    })
    .strict(),
]);
export type CompatVerdict = z.infer<typeof CompatVerdict>;

/**
 * A host older than the minimum must update; a host ahead of the server means the server
 * must. A host version that cannot be compared (a source checkout) gets no verdict.
 */
export function hostCompat(hostVersion: string, serverVersion: string): CompatVerdict | undefined {
  const behind = compareVersions(hostVersion, MIN_SUPPORTED_HOST_VERSION);
  if (behind === null) return undefined;
  if (behind < 0) {
    return {
      state: 'too_old',
      current: hostVersion,
      required: MIN_SUPPORTED_HOST_VERSION,
      remedy: 'update_host',
    };
  }
  if ((compareVersions(hostVersion, serverVersion) ?? 0) > 0) {
    return {
      state: 'too_new',
      current: serverVersion,
      required: hostVersion,
      remedy: 'update_server',
    };
  }
  return { state: 'compatible' };
}

/** The one message every surface shows for a verdict; undefined when compatible. */
export function describeCompat(hostName: string, verdict: CompatVerdict): string | undefined {
  if (verdict.state === 'compatible') return undefined;
  const { current, required } = verdict;
  return verdict.state === 'too_old'
    ? `The server has upgraded. ${hostName} is on ${current} and needs ${required} or newer.`
    : `${hostName} is ahead of the server. The server is on ${current} and needs ${required} or newer.`;
}

/** The one notice for every host: what is wrong, and which hosts a retry reaches. */
export interface UpdateNotice {
  /** One line per host. */
  lines: string[];
  /** Hosts whose update the button retries. */
  hostIds: string[];
  /** The server itself must update (only offered with auto-update off: a host ahead of it). */
  updateServer: boolean;
}

/**
 * The single banner a surface shows for updates (spec/11 § What a person is told). With
 * auto-update on, a version gap is the system's to close, so only an update that has really
 * failed or stuck is shown, with what failed. With it off, a gap is the person's to close and
 * is shown too. Either way it is one notice across all hosts, never one per host.
 */
export function updateNotice(
  hosts: ReadonlyArray<{ hostId: string; report: HostReport }>,
  autoUpdate: boolean,
): UpdateNotice | undefined {
  const notice: UpdateNotice = { lines: [], hostIds: [], updateServer: false };
  for (const { hostId, report } of hosts) {
    const verdict = report.compat;
    const gap = verdict && verdict.state !== 'compatible' ? verdict : undefined;
    const stuck = gap?.remedy === 'update_server' ? undefined : describeStuckUpdate(report);
    if (stuck) {
      notice.lines.push(stuck);
      notice.hostIds.push(hostId);
    } else if (gap && !autoUpdate) {
      notice.lines.push(describeCompat(report.hostName, gap)!);
      if (gap.remedy === 'update_server') notice.updateServer = true;
      else notice.hostIds.push(hostId);
    }
  }
  return notice.lines.length > 0 ? notice : undefined;
}

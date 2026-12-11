// What a host says about its own update, userEnv and sandbox on `host.host`
// (spec/02 § Updating, § Host environment). The host reports facts from its
// update record; every surface and the server's notification word them with
// `describeUpdateStatus`, so they cannot disagree.

import { z } from 'zod';
import type { HostInfoEvent } from './events.js';

export const UPDATE_PHASES = ['download', 'verify', 'activate', 'restart', 'probation'] as const;
export const UPDATE_RESULTS = ['succeeded', 'failed', 'rolled-back', 'held'] as const;
export const UPDATE_CODES = [
  'network',
  'timeout',
  'disk',
  'artifact-pending',
  'signature',
  'target',
  'selfcheck',
  'service',
  'installer',
  'interrupted',
  'probation',
  'call',
] as const;

export const HostUpdateStatus = z
  .object({
    /** The newest published build for this host, once a check has seen one. */
    wanted: z.string().min(1).optional(),
    /** Where the attempt in flight is. Absent when none is. */
    phase: z.enum(UPDATE_PHASES).optional(),
    /** What the last attempt came to. */
    outcome: z
      .object({
        result: z.enum(UPDATE_RESULTS),
        kind: z.enum(['transient', 'permanent']).optional(),
        code: z.enum(UPDATE_CODES).optional(),
        message: z.string(),
        at: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** When this version first failed or was held (ms since epoch). */
    since: z.number().int().nonnegative().optional(),
    /** When the host will try again; absent when it has stopped until a newer build or a manual Update. */
    nextRetryAt: z.number().int().nonnegative().optional(),
    /** The host has judged the update stuck: held or failing for `UPDATE_STUCK_AFTER_MS`. */
    stuck: z.literal(true).optional(),
    /** Post-activation steps that failed on the last update. The host works without them. */
    failedTasks: z
      .array(z.object({ id: z.string().min(1), message: z.string() }).strict())
      .optional(),
  })
  .strict();
export type HostUpdateStatus = z.infer<typeof HostUpdateStatus>;

/** The login-shell PATH every chat and tool call runs with. */
export const UserEnvState = z.discriminatedUnion('state', [
  z.object({ state: z.literal('resolving') }).strict(),
  z
    .object({
      state: z.literal('resolved'),
      at: z.number().int().nonnegative(),
      /** Set when the latest refresh failed and the earlier value is still in use. */
      refreshError: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ state: z.literal('unresolved'), reason: z.string().min(1) }).strict(),
]);
export type UserEnvState = z.infer<typeof UserEnvState>;

/** Whether the agent sandbox this host runs every turn inside works. */
export const SandboxState = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready') }).strict(),
  z
    .object({
      state: z.literal('unavailable'),
      reason: z.string().min(1),
      /** The one command or step that fixes it. */
      remedy: z.string().min(1).optional(),
    })
    .strict(),
]);
export type SandboxState = z.infer<typeof SandboxState>;

const WHY: Record<(typeof UPDATE_CODES)[number], string> = {
  network: 'the update server could not be reached',
  timeout: 'the update timed out',
  disk: 'this computer is out of disk space',
  'artifact-pending': 'the new build is not ready for this computer yet',
  signature: 'the download failed its signature check',
  target: 'the build is not for this computer',
  selfcheck: 'the new build failed its self-check on this computer',
  service: 'the service manager refused the restart',
  installer: 'the installer failed',
  interrupted: 'the update was interrupted',
  probation: 'the new build did not stay up and was rolled back',
  call: 'held by a call that has not ended',
};

/**
 * The status a surface should read: the host's own, or, for a host that predates
 * it, the one derived from its legacy `updateStuck`. Goes with the legacy fields.
 */
/** A host's report as surfaces hold it, without its frame `type`. */
export type HostReport = Omit<HostInfoEvent, 'type'>;

export function updateStatusOf(host: HostReport): HostUpdateStatus | undefined {
  if (host.update) return host.update;
  const legacy = host.updateStuck;
  if (!legacy) return undefined;
  return {
    ...(legacy.latestVersion ? { wanted: legacy.latestVersion } : {}),
    since: legacy.since,
    stuck: true,
    outcome: {
      result: legacy.reason === 'call' ? 'held' : 'failed',
      code: legacy.reason === 'call' ? 'call' : 'installer',
      message: legacy.error ?? '',
      at: legacy.since,
    },
  };
}

/** Why a stuck update is stuck, in one line; undefined while the host does not call it stuck. */
export function describeUpdateStatus(
  hostName: string,
  hostVersion: string,
  status: HostUpdateStatus,
): string | undefined {
  const { code, message } = status.outcome ?? {};
  if (!status.stuck || !code) return undefined;
  const target = status.wanted ? ` to ${status.wanted}` : '';
  const detail = code !== 'call' && message ? `: ${message}` : '';
  return `${hostName} can’t update${target}: still on ${hostVersion}, ${WHY[code]}${detail}`;
}

/** `describeUpdateStatus` for a whole report, whichever shape the host sent. */
export function describeStuckUpdate(report: HostReport): string | undefined {
  const status = updateStatusOf(report);
  return status ? describeUpdateStatus(report.hostName, report.hostVersion, status) : undefined;
}

/** What a person can do about a host problem from where they read it. */
export type HostIssueFix =
  | { readonly kind: 'update' }
  | { readonly kind: 'install-backend'; readonly backendId: string };

/** One thing wrong with a host, said once for every surface: what, why, and the fix if there is one. */
export interface HostIssue {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly fix?: HostIssueFix;
}

/** Everything a host reports that needs the person's attention: a backend that is broken, a stuck update, PATH, sandbox. */
export function hostIssues(report: HostReport): HostIssue[] {
  const issues: HostIssue[] = [];
  for (const b of report.backends) {
    if (b.state !== 'failed' && !(b.state === 'absent' && b.error)) continue;
    issues.push({
      id: `backend:${b.id}`,
      title: b.state === 'failed' ? `${b.label} isn’t working` : `${b.label} couldn’t install`,
      ...(b.error ? { detail: b.error } : {}),
      fix: { kind: 'install-backend', backendId: b.id },
    });
  }
  const update = updateStatusOf(report);
  if (update?.stuck && update.outcome?.code) {
    const { code, message } = update.outcome;
    issues.push({
      id: 'update',
      title: `Can’t update${update.wanted ? ` to ${update.wanted}` : ''}`,
      detail: `Still on ${report.hostVersion}, ${WHY[code]}${code !== 'call' && message ? `: ${message}` : ''}`,
      fix: { kind: 'update' },
    });
  }
  const env = report.userEnv;
  if (env?.state === 'unresolved') {
    issues.push({ id: 'env', title: 'Couldn’t read your shell’s PATH', detail: env.reason });
  } else if (env?.state === 'resolved' && env.refreshError) {
    issues.push({
      id: 'env',
      title: 'Couldn’t refresh your shell’s PATH',
      detail: env.refreshError,
    });
  }
  if (report.sandbox?.state === 'unavailable') {
    const { reason, remedy } = report.sandbox;
    issues.push({
      id: 'sandbox',
      title: 'The agent sandbox is unavailable',
      detail: remedy ? `${reason}. ${remedy}` : reason,
    });
  }
  return issues;
}

/** An issue as one line: what it is, then why. */
export function issueLine(issue: HostIssue): string {
  return issue.detail ? `${issue.title}: ${issue.detail}` : issue.title;
}

/** The hosts whose update is stuck, in the order given. */
export function stuckHostReports<R extends HostReport>(
  reports: ReadonlyArray<R | null | undefined>,
): R[] {
  return reports.filter(
    (r): r is R => r !== null && r !== undefined && updateStatusOf(r)?.stuck === true,
  );
}

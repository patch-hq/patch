// Report a problem (spec/21 § Report a problem): the server's half. It lists
// what a report can include, and collects one log at a time, windowed, scrubbed
// and capped, exactly as the reporter will preview and send it. It never sends
// anything anywhere: the reporter files the issue themselves on GitHub.

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import {
  ProblemReportLogRequest,
  REPORT_LOG_MAX_BYTES,
  type ProblemReportInfo,
  type ProblemReportLog,
  type ReportSource,
  type ReportVersionRow,
} from '@patch/wire/problem-report';
import type { DeviceLogPuller } from './device-log-routes.js';
import { authed } from './http/authed.js';
import { readHostLogTail, type HostLogDeps } from './host-log.js';
import { scrubUncut } from './issue-scrub.js';
import { configuredPublicUrl } from './public-url.js';
import type { ClientBuildInfo, PresenceTracker } from './presence.js';
import type { Registry, SurfaceRecord } from './registry.js';

/**
 * What a report calls a surface, or null for one it leaves out. The desktop app
 * connects as a web surface; what tells it from a browser is that it reports
 * its installed app's version.
 */
function kindOf(s: SurfaceRecord, build: ClientBuildInfo | undefined): string | null {
  if (s.surfaceKind === 'mobile') return 'Android phone';
  if (s.surfaceKind === 'desktop') return 'Desktop';
  if (s.surfaceKind === 'web') return build?.nativeVersion ? 'Desktop' : 'Browser';
  return null;
}

/** Phones and the desktop app keep a developer log to pull; a browser keeps none. */
function keepsLog(kind: string): boolean {
  return kind === 'Android phone' || kind === 'Desktop';
}

interface ReportDevice {
  item: SurfaceRecord;
  label: string;
  build: ClientBuildInfo | undefined;
  keepsLog: boolean;
}

/** Fields that carry names or content rather than what happened; dropped from every JSON log line. */
const DROP_KEYS = new Set([
  'hostname',
  'hostName',
  'deviceName',
  'chatName',
  'name',
  'label',
  'title',
  'text',
  'prompt',
  'content',
  'transcript',
  'folder',
  'cwd',
  'email',
]);

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ULID = /\b[0-9A-HJKMNP-TV-Z]{26}\b/g;
const LONG_HEX = /\b[0-9a-f]{24,}\b/gi;
const LOCAL_HOST = /\b[A-Za-z0-9-]+\.(?:local|lan|home|internal)\b/g;

export interface ScrubOptions {
  /** Keeps one report's pseudonyms the same across its logs, and unlinkable to any other report. */
  salt: string;
  /** The account's own names (hosts, devices), replaced wherever they appear. */
  names: string[];
  /** The server's own domains: every hostname under one becomes `<host>`. */
  domains: string[];
}

/**
 * The domain a public address sits under (`patch.example.co.uk` → `example.co.uk`),
 * so sibling hostnames the owner runs (a link host, a relay) are removed too.
 * An IP address is kept whole. Empty when the server has no public address.
 */
export function ownDomains(publicUrl: string): string[] {
  if (!publicUrl) return [];
  const host = new URL(publicUrl).hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(':')) return [host];
  const labels = host.split('.');
  if (labels.length <= 2) return [host];
  const secondLevel = labels.at(-2)!.length <= 3 && labels.at(-1)!.length === 2;
  return [labels.slice(secondLevel ? -3 : -2).join('.')];
}

/** Drop the named-content fields at any depth (the phone nests its own under `fields`). */
function dropKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropKeys);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) if (!DROP_KEYS.has(k)) out[k] = dropKeys(v);
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One log made safe to publish: identifying JSON fields dropped, ids replaced
 * by short salted pseudonyms (so one call can still be followed across files),
 * known names and local hostnames removed, then the issue scrubber's rules.
 */
export function scrubLog(content: string, opts: ScrubOptions): string {
  const pseudonym = (id: string): string =>
    `id-${createHash('sha256').update(`${opts.salt}:${id.toLowerCase()}`).digest('hex').slice(0, 8)}`;
  const names = opts.names
    .map((n) => n.trim())
    .filter((n) => n.length >= 3)
    .sort((a, b) => b.length - a.length);
  const nameRe =
    names.length > 0
      ? new RegExp(`(?<![A-Za-z0-9])(?:${names.map(escapeRe).join('|')})(?![A-Za-z0-9])`, 'gi')
      : null;
  const domainRe =
    opts.domains.length > 0
      ? new RegExp(
          `(?<![A-Za-z0-9.-])(?:[A-Za-z0-9-]+\\.)*(?:${opts.domains.map(escapeRe).join('|')})(?![A-Za-z0-9-])`,
          'gi',
        )
      : null;
  return content
    .split('\n')
    .map((line) => {
      let out = line;
      if (out.startsWith('{')) {
        try {
          out = JSON.stringify(dropKeys(JSON.parse(out)));
        } catch {
          // Not JSON after all: scrubbed as text below.
        }
      }
      out = out.replace(UUID, pseudonym).replace(ULID, pseudonym).replace(LONG_HEX, pseudonym);
      if (domainRe) out = out.replace(domainRe, '<host>');
      if (nameRe) out = out.replace(nameRe, '<name>');
      out = out.replace(LOCAL_HOST, '<host>');
      return scrubUncut(out);
    })
    .join('\n');
}

/**
 * A log line's time in epoch ms: host lines say `time`, the phone's `t`, and the
 * desktop's ui.log is plain text that starts with an ISO timestamp.
 */
export function lineTime(line: string): number | null {
  const lead = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s/.exec(line);
  if (lead) return Date.parse(lead[1]!);
  const m = /"(?:time|t|ts)":\s*(?:(\d{10,})|"([^"]+)")/.exec(line);
  if (!m) return null;
  if (m[1] !== undefined) return Number(m[1]);
  const at = Date.parse(m[2]!);
  return Number.isNaN(at) ? null : at;
}

/**
 * The lines since `sinceMs`. A line with no time of its own (a stack's
 * continuation) goes with the line before it.
 */
export function windowLines(lines: string[], sinceMs: number): string[] {
  const kept: string[] = [];
  let keep = false;
  for (const line of lines) {
    if (line === '') continue;
    const at = lineTime(line);
    if (at !== null) keep = at >= sinceMs;
    if (keep) kept.push(line);
  }
  return kept;
}

/** The newest whole lines that fit in `maxBytes`. */
export function capNewest(
  lines: string[],
  maxBytes: number,
): { lines: string[]; trimmed: boolean } {
  let bytes = 0;
  let i = lines.length;
  while (i > 0) {
    const next = Buffer.byteLength(lines[i - 1]!, 'utf8') + 1;
    if (bytes + next > maxBytes) break;
    bytes += next;
    i--;
  }
  return { lines: lines.slice(i), trimmed: i > 0 };
}

/** Labels by kind, numbered from the second of a kind: "Android phone", "Android phone 2". */
function numbered<T>(items: T[], kindOf: (t: T) => string): { item: T; label: string }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const kind = kindOf(item);
    const n = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, n);
    return { item, label: n === 1 ? kind : `${kind} ${n}` };
  });
}

function fileFor(label: string): string {
  return `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.log`;
}

interface HostRow {
  hostId: string;
  hostName: string | null;
  online: boolean;
  version: string | null;
}

export interface ProblemReportDeps {
  logger: Logger;
  registry: Registry;
  presence: Pick<PresenceTracker, 'snapshot'>;
  deviceLogs: DeviceLogPuller;
  hostLog: HostLogDeps;
  hosts: () => HostRow[];
  repo: string;
  serverVersion: string;
  now?: () => number;
}

export function registerProblemReportRoutes(app: FastifyInstance, deps: ProblemReportDeps): void {
  const now = deps.now ?? Date.now;

  /**
   * The linked devices the server has heard from since it started, by kind. One
   * linked long ago and never seen since says nothing a report can use.
   */
  function surfaces(): ReportDevice[] {
    const seen = new Map(deps.presence.snapshot().map((p) => [p.surfaceId, p] as const));
    const linked = deps.registry
      .listSurfaces()
      .filter((s) => s.revoked !== true && seen.has(s.surfaceId))
      .map((s) => ({ s, build: seen.get(s.surfaceId)!.build }))
      .map(({ s, build }) => ({ s, build, kind: kindOf(s, build) }))
      .filter(
        (d): d is { s: SurfaceRecord; build: ClientBuildInfo | undefined; kind: string } =>
          d.kind !== null,
      )
      .sort((a, b) => a.s.issuedAt - b.s.issuedAt);
    return numbered(linked, (d) => d.kind).map(({ item, label }) => ({
      item: item.s,
      label,
      build: item.build,
      keepsLog: keepsLog(item.kind),
    }));
  }

  function hosts(): { item: HostRow; label: string }[] {
    return numbered(deps.hosts(), () => 'Host');
  }

  /** Every name the account gave its machines, for the scrubber to remove. */
  function accountNames(): string[] {
    return [
      ...deps.registry.listSurfaces().map((s) => s.label),
      ...deps.hosts().flatMap((h) => (h.hostName ? [h.hostName] : [])),
    ];
  }

  app.get(
    '/api/problem-report',
    authed(deps.registry, async (_req, reply, auth) => {
      const loggingOn = deps.deviceLogs.enabled();
      const devices = surfaces();
      const hostRows = hosts();
      const versions: ReportVersionRow[] = [
        { label: 'Server', version: deps.serverVersion, nativeVersion: null },
        ...hostRows.map(({ item, label }) => ({
          label,
          version: item.version,
          nativeVersion: null,
        })),
        ...devices.map(({ label, build }) => ({
          label,
          version: build?.version ?? null,
          nativeVersion: build?.nativeVersion ?? null,
        })),
      ];
      const sources: ReportSource[] = [
        ...devices
          .filter((d) => d.keepsLog)
          .map(({ item, label }) => {
            const unavailable = !loggingOn
              ? 'Developer logging is off'
              : !deps.deviceLogs.live(auth.accountId, item.surfaceId)
                ? 'Not connected'
                : undefined;
            return {
              id: `device:${item.surfaceId}`,
              kind: 'device' as const,
              label: `Developer log · ${label}`,
              name: item.label,
              file: fileFor(label),
              current: item.surfaceId === auth.surfaceId,
              ...(unavailable ? { unavailable } : {}),
            };
          }),
        ...hostRows.map(({ item, label }) => ({
          id: `host:${item.hostId}`,
          kind: 'host' as const,
          label: `Host log · ${label}`,
          name: item.hostName ?? label,
          file: fileFor(label),
          current: false,
          ...(item.online ? {} : { unavailable: 'Offline' }),
        })),
      ];
      const info: ProblemReportInfo = {
        repo: deps.repo,
        reporter: devices.find(({ item }) => item.surfaceId === auth.surfaceId)?.label ?? 'Patch',
        developerLogging: loggingOn,
        versions,
        sources,
      };
      return reply.code(200).send(info);
    }),
  );

  app.post(
    '/api/problem-report/log',
    authed(deps.registry, async (req, reply, auth) => {
      const parsed = ProblemReportLogRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const { source, hours, salt } = parsed.data;
      const sinceMs = now() - hours * 3_600_000;
      let raw: string[];
      let file: string;
      if (source.startsWith('device:')) {
        const surfaceId = source.slice('device:'.length);
        const found = surfaces().find((d) => d.item.surfaceId === surfaceId && d.keepsLog);
        if (!found)
          return reply.code(404).send({ error: 'no_such_source', message: 'no such device' });
        if (!deps.deviceLogs.live(auth.accountId, surfaceId)) {
          return reply
            .code(409)
            .send({ error: 'device_offline', message: `${found.label} is not connected` });
        }
        const out = await deps.deviceLogs.pull(surfaceId, found.label, sinceMs);
        if (!out.ok) return reply.code(out.status).send({ error: out.error, message: out.message });
        raw = out.content.split('\n');
        file = fileFor(found.label);
      } else if (source.startsWith('host:')) {
        const hostId = source.slice('host:'.length);
        const found = hosts().find(({ item }) => item.hostId === hostId);
        if (!found)
          return reply.code(404).send({ error: 'no_such_source', message: 'no such host' });
        // Read a little more than the cap: windowing and scrubbing only ever shrink it.
        const out = await readHostLogTail(
          deps.hostLog,
          hostId,
          REPORT_LOG_MAX_BYTES,
          auth.surfaceId,
        );
        if (!out.ok) {
          return reply
            .code(out.error.code === 'daemon_unavailable' ? 503 : 502)
            .send({ error: out.error.code, message: `${found.label}: ${out.error.message}` });
        }
        raw = out.result.lines;
        file = fileFor(found.label);
      } else {
        return reply
          .code(400)
          .send({ error: 'invalid body', message: 'source is device:… or host:…' });
      }
      const windowed = windowLines(raw, sinceMs);
      const scrubbed = scrubLog(windowed.join('\n'), {
        salt,
        names: accountNames(),
        domains: ownDomains(configuredPublicUrl()),
      }).split('\n');
      const capped = capNewest(
        scrubbed.filter((l) => l !== ''),
        REPORT_LOG_MAX_BYTES,
      );
      let from: number | null = null;
      let to: number | null = null;
      for (const line of capped.lines) {
        const at = lineTime(line);
        if (at === null) continue;
        from = from === null ? at : Math.min(from, at);
        to = to === null ? at : Math.max(to, at);
      }
      const content = capped.lines.length > 0 ? `${capped.lines.join('\n')}\n` : '';
      const log: ProblemReportLog = {
        source,
        file,
        content,
        lines: capped.lines.length,
        bytes: Buffer.byteLength(content, 'utf8'),
        from,
        to,
        trimmed: capped.trimmed,
      };
      deps.logger.info(
        { source, lines: log.lines, bytes: log.bytes },
        'problem report log collected',
      );
      return reply.code(200).send(log);
    }),
  );
}

import type { HostLink } from './host-link.js';
import { type IssueFiler, type RefusedEntry, hostTurnFailureReport } from './issue-filer.js';
import { isPeerWsProtocolError } from './ws-peer-errors.js';

export const PINO_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-patch-internal-token"]',
  'req.headers["x-patch-local-admin"]',
  'internalToken',
  '*.internalToken',
  'localKey',
  '*.localKey',
  'oauthAccessToken',
  '*.oauthAccessToken',
  'credential',
  'auth',
  'token',
  '*.token',
  // Never log raw bodies or webhook event data even if a future code path tries to.
  'req.body',
  '*.payload',
  '*.event.data',
  // The generic `*.token` rule already catches the Expo push token; these hold
  // if the field is renamed or nested beside an unrelated `token`.
  'pushToken',
  '*.pushToken',
];

export const UNMATCHED_ROUTE = '<unmatched>';

/** A request Fastify matched carries its route; the raw request of a failed match carries none. */
interface RoutedRequest {
  method: string;
  routeOptions?: { url?: string };
}

/** The route pattern a request matched (`/api/webhooks/:id`), never the address it asked for. */
export function routeOf(req: RoutedRequest): string {
  return req.routeOptions?.url ?? UNMATCHED_ROUTE;
}

/** All a log line says of a request: a URL carries secrets in its path and query. */
function requestLogFields(req: RoutedRequest): { method: string; route: string } {
  return { method: req.method, route: routeOf(req) };
}

type LogMethod = (
  this: unknown,
  args: unknown[],
  method: (...a: unknown[]) => void,
  level: number,
) => void;

/** The `{ error, err }` an error-level log line carries, as the issue filer's report. */
function errorLogReport(args: unknown[]) {
  const first = args[0];
  const err =
    first instanceof Error
      ? first
      : typeof first === 'object' && first !== null
        ? ((first as { err?: unknown }).err ?? (first as { error?: unknown }).error)
        : undefined;
  const msg = args.find((a): a is string => typeof a === 'string');
  const message = err instanceof Error ? err.message : (msg ?? '');
  if (message === '') return null;
  // A phone crash is filed by its route as a `client-crash` report with its own
  // message and stack; its error log line would otherwise file a second issue.
  if (typeof first === 'object' && first !== null && 'clientCrash' in first) return null;
  return {
    kind: 'server-error' as const,
    message: msg && err instanceof Error ? `${msg}: ${err.message}` : message,
    stack: err instanceof Error ? err.stack : undefined,
    surface: 'server' as const,
    ...(typeof first === 'object' && first !== null && 'refusedEntry' in first
      ? { refusedEntry: first.refusedEntry as RefusedEntry }
      : {}),
  };
}

/**
 * The Fastify logger option: redaction, the request serializer, plus a hook that hands every
 * error-level line to the issue filer once one is attached. A caller's own
 * `logMethod` hook (tests read log lines this way) still runs.
 */
export function createLogging(requested: boolean | object | undefined) {
  let onError: ((args: unknown[]) => void) | null = null;
  const issueHook: LogMethod = function (args, method, level) {
    // A peer breaking the WebSocket protocol is its own fault: warn, and never filed.
    if (level === 50 && isPeerWsProtocolError(args[0])) {
      (this as { warn(...a: unknown[]): void }).warn(...args);
      return;
    }
    if (level >= 50) onError?.(args);
    method.apply(this, args);
  };
  const base = {
    redact: { paths: PINO_REDACT_PATHS, remove: true },
    serializers: { req: requestLogFields },
    hooks: { logMethod: issueHook },
  };

  let option: boolean | object | undefined = requested ?? false;
  if (typeof requested === 'object' && requested !== null) {
    const callerHook = (requested as { hooks?: { logMethod?: LogMethod } }).hooks?.logMethod;
    const logMethod: LogMethod = function (args, method, level) {
      if (!callerHook) return issueHook.call(this, args, method, level);
      return callerHook.call(
        this,
        args,
        (...a: unknown[]) => issueHook.call(this, a, method, level),
        level,
      );
    };
    option = { ...requested, ...base, hooks: { logMethod } };
  } else if (requested === true) {
    option = base;
  }

  return {
    option,
    /** File error log lines, and a host's failed turns, as issues. */
    fileErrorsWith(filer: IssueFiler, hostLink: Pick<HostLink, 'onEvent'>): void {
      onError = (args) => {
        const report = errorLogReport(args);
        if (report) filer.reportAuto(report);
      };
      hostLink.onEvent((event, from) => {
        const report = hostTurnFailureReport(event, from);
        if (report) filer.reportAuto(report);
      });
    },
  };
}

export type Logging = ReturnType<typeof createLogging>;

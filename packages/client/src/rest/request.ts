// The one REST request layer. A non-2xx answer is thrown as an ApiError; nothing is swallowed.
// A call whose credential ran out renews it once and asks again. A request that got no answer at all holds
// until the link returns and goes again (`holdUntilReached`), except a POST that is not marked `repeatable`; the caller sees it fail only when the link proves
// to be working, so the server is there and not answering.

import { holdUntilReached, noAnswer, untilConnected, watchConnection } from './hold.js';
import {
  CheckChallenge,
  DEVICE_PROOF_HEADER,
  NEEDS_PROOF_ERROR,
  NOT_FOUND_CODE,
  SESSION_EXPIRED,
  isExpiredAnswer,
  sendRenewing,
} from '@patch/wire';
import { deviceChecker } from '../check/checker.js';
import { askToBeAllowed, proofHeader, proveRoute } from '../check/flow.js';
import { routeWhat, stopWords, type CheckStop } from '../check/words.js';
import { requestProof } from '../lib/deviceProof.js';
import {
  credentialPlatform,
  platform,
  restPlatform,
  type RequestBody,
  type UploadPart,
} from '../platform.js';

export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly body: unknown;
  /** The `Retry-After` header, when the server sent one. */
  readonly retryAfter: string | null;
  constructor(status: number, message: string, body: unknown, retryAfter: string | null = null) {
    super(message);
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
  /** The server's error code, the part of the message that is safe to match on. */
  get code(): string {
    return errorFields(this.body, this.status).code;
  }
  /** The thing asked about does not exist: the server said so by its code, which a proxy's bare 404 never carries. */
  get isNotFound(): boolean {
    const body = this.body as Record<string, unknown> | null;
    return this.status === 404 && typeof body === 'object' && body?.['code'] === NOT_FOUND_CODE;
  }
  /** The server's own sentence, when it sent one. */
  get detail(): string | null {
    return errorFields(this.body, this.status).detail;
  }
}

/** A checked call that did not go through, and why: its message is the words for the person. */
export class CheckStopped extends Error {
  override readonly name = 'CheckStopped';
  readonly stop: CheckStop;
  constructor(stop: CheckStop) {
    super(stopWords(stop, deviceChecker()?.kind));
    this.stop = stop;
  }
}

const REFUSED_AS: Record<string, CheckStop> = {
  check_failed: 'failed',
  check_unknown_device: 'unknown-device',
  check_unreadable: 'unreadable',
};

/** A checked route, called without its proof, is refused with the challenge for that very call; this sends it again with the proof. */
async function checked<T>(
  path: string,
  init: RequestOptions,
  run: (i: RequestOptions) => Promise<T>,
): Promise<T> {
  const refused = async (e: unknown): Promise<never> => {
    const stop = e instanceof ApiError ? REFUSED_AS[e.code] : undefined;
    if (!stop) throw e;
    if (stop === 'unknown-device') void askToBeAllowed();
    throw new CheckStopped(stop);
  };
  let first: unknown;
  try {
    return await run(init);
  } catch (e) {
    const challenge =
      e instanceof ApiError && e.code === 'check_required'
        ? CheckChallenge.safeParse((e.body as { challenge?: unknown }).challenge)
        : undefined;
    if (!challenge?.success) return refused(e);
    first = challenge.data;
  }
  const proved = await proveRoute(first as CheckChallenge, routeWhat(path));
  if (!proved.ok) {
    if (proved.stop === 'unknown-device') void askToBeAllowed();
    throw new CheckStopped(proved.stop);
  }
  try {
    return await run({ ...init, headers: { ...init.headers, ...proofHeader(proved.proof!) } });
  } catch (e) {
    return refused(e);
  }
}

/** The host a request needed is offline — a state to show calmly, not a failure to report. */
export function isHostOffline(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    typeof err.body === 'object' &&
    err.body !== null &&
    (err.body as Record<string, unknown>)['error'] === 'host_offline'
  );
}

export interface RequestOptions {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as well as the credential. */
  headers?: Record<string, string>;
  /** Asked of this server and not the paired one: it is sent no credential. */
  to?: { origin: string; fetch: typeof fetch };
  /** Sent as multipart/form-data. */
  form?: { fields?: Record<string, string>; parts: UploadPart[] };
  signal?: AbortSignal | undefined;
  /** Ceiling on one attempt, from sending to the answer. Waiting for the link is not counted, and `signal` then ends only that wait. */
  timeoutMs?: number;
  /** The answer is read as it arrives. */
  stream?: boolean;
  /** The request outlives the page that sent it (a save on the way out). */
  keepalive?: boolean;
  /** A POST that is safe to send again when it got no answer: it names what it makes by an id the device chose, or sets an absolute value. */
  repeatable?: boolean;
  /** Bytes handed over so far, of the whole body. The attempt's ceiling then counts from the last movement, not from the start. */
  onProgress?: (sent: number, total: number) => void;
}

const PROXY_GAP = new Set([502, 503, 504]);

const isPatchError = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  typeof (body as { error?: unknown }).error === 'string';

/** The message for a non-2xx body: the code, with the host's detail when it sent one. */
function errorFields(parsed: unknown, status: number): { code: string; detail: string | null } {
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const code = obj && 'error' in obj ? String(obj['error']) : `HTTP ${status}`;
  const detail = obj && typeof obj['message'] === 'string' ? obj['message'] : null;
  return { code, detail };
}

/** Codes whose detail is the host's own complete sentence. */
const WHOLE_SENTENCE: ReadonlySet<string> = new Set([
  'voice_key_missing',
  'transcription_failed',
  'unsupported_format',
  'manager_home',
  'manager_folder',
  'check_failed',
  'check_unknown_device',
  'check_unreadable',
]);

function errorMessageFrom(parsed: unknown, status: number): string {
  const { code, detail } = errorFields(parsed, status);
  if (detail && WHOLE_SENTENCE.has(code)) return detail;
  return detail ? `${code}: ${detail}` : code;
}

/** What the body says: parsed JSON, else its text, else null when empty. */
async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The part of XMLHttpRequest the progress transport uses; this package has no DOM types. */
interface Xhr {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: unknown): void;
  abort(): void;
  getAllResponseHeaders(): string;
  upload: { onprogress: ((e: { loaded: number; total: number }) => void) | null };
  responseType: string;
  responseText: string;
  status: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
}

/** A fetch that reports how much of the body has gone: XMLHttpRequest is the one transport on web and phone that says. */
function progressFetch(onProgress: (sent: number, total: number) => void): typeof fetch {
  return (url, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const xhr = new (globalThis as unknown as { XMLHttpRequest: new () => Xhr }).XMLHttpRequest();
      const signal = init.signal;
      const onAbort = (): void => xhr.abort();
      xhr.open(init.method as string, String(url));
      new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
      xhr.responseType = 'text';
      xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total);
      xhr.onload = () => {
        signal?.removeEventListener('abort', onAbort);
        const headers = new Headers();
        for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
          const at = line.indexOf(':');
          if (at > 0) headers.append(line.slice(0, at).trim(), line.slice(at + 1).trim());
        }
        resolve(
          new Response(xhr.responseText === '' ? null : xhr.responseText, {
            status: xhr.status,
            headers,
          }),
        );
      };
      xhr.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new TypeError('Network request failed'));
      };
      xhr.onabort = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(signal?.reason ?? new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      xhr.send(init.body ?? null);
    });
}

function attempt(path: string, init: RequestOptions): Promise<Response> {
  const { timeoutMs } = init;
  return timeoutMs === undefined ? attemptOnce(path, init) : attemptWithin(timeoutMs, path, init);
}

function attemptWithin(ms: number, path: string, init: RequestOptions): Promise<Response> {
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), ms);
  const onProgress =
    init.onProgress &&
    ((sent: number, total: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), ms);
      init.onProgress!(sent, total);
    });
  return attemptOnce(path, { ...init, signal: abort.signal, ...(onProgress ? { onProgress } : {}) })
    .catch((e: unknown) => {
      throw abort.signal.aborted ? noAnswer(new Error(`no answer within ${ms / 1000}s`)) : e;
    })
    .finally(() => clearTimeout(timer));
}

interface Flight {
  abort: AbortController;
  /** Stops forwarding the caller's abort to this request. */
  detach(): void;
  cut: boolean;
}

function takeOff(init: RequestOptions): Flight {
  const abort = new AbortController();
  const forward = (): void => abort.abort(init.signal!.reason);
  if (init.signal?.aborted) forward();
  else init.signal?.addEventListener('abort', forward, { once: true });
  return {
    abort,
    detach: () => init.signal?.removeEventListener('abort', forward),
    cut: false,
  };
}

/**
 * A read is safe to send again, so one on a connection that may be dead (`watchConnection`) is. When the socket is
 * replaced the read goes again beside the first, which a dropped socket does not prove dead: the first answer wins
 * and the other is let go, with at most two out, the oldest and the newest. When the route changes the old
 * connection is gone and the read goes again in its place. On a link that has not changed nothing sends it again,
 * however long the server takes. The caller's abort reaches the request that answers until its body is read.
 */
function attemptWatched<T>(
  path: string,
  init: RequestOptions,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const out: Flight[] = [];
    const letGo = (flights: Flight[]): void => {
      for (const f of flights) {
        f.cut = true;
        f.abort.abort();
        f.detach();
        out.splice(out.indexOf(f), 1);
      }
    };
    const end = (finish: () => void, winner?: Flight): void => {
      stop();
      letGo(out.filter((f) => f !== winner));
      finish();
    };
    const fly = (): void => {
      const f = takeOff(init);
      out.push(f);
      attemptOnce(path, { ...init, signal: f.abort.signal })
        .then(async (res) => ({ res, value: await consume(res) }))
        .then(
          ({ res, value }) => {
            if (f.cut) return;
            if (res.bodyUsed) f.detach();
            end(() => resolve(value), f);
          },
          (e: unknown) => {
            f.detach();
            if (f.cut) return;
            out.splice(out.indexOf(f), 1);
            if (!(e instanceof ApiError) && out.length > 0) return;
            end(() => reject(e));
          },
        );
    };
    const stop = watchConnection({
      replaced() {
        if (out.length > 1) letGo([out[1]!]);
        fly();
      },
      rerouted() {
        letGo([...out]);
        fly();
      },
    });
    fly();
  });
}

async function attemptOnce(path: string, init: RequestOptions): Promise<Response> {
  const headers = new Headers(init.headers);
  // The address and the credential are read together, so one server's never goes to another.
  const url = init.to ? `${init.to.origin}${path}` : platform().serverUrl(path);
  const credential = init.to ? null : credentialPlatform().load();
  if (credential) {
    headers.set('authorization', `Bearer ${credential}`);
    const proving = requestProof(credential);
    const proof = proving && (await proving);
    if (proof) headers.set(DEVICE_PROOF_HEADER, proof);
  }
  let body: RequestBody | null = null;
  if (init.form) {
    const made = await restPlatform().multipart(init.form.fields ?? {}, init.form.parts);
    for (const [name, value] of Object.entries(made.headers)) headers.set(name, value);
    body = made.body;
  } else if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }
  const send = init.stream
    ? restPlatform().streamFetch
    : init.onProgress && restPlatform().reportsUploads()
      ? progressFetch(init.onProgress)
      : (init.to?.fetch ?? fetch);
  let res: Response;
  try {
    res = await send(url, {
      method: init.method ?? 'GET',
      headers,
      body,
      ...(init.signal ? { signal: init.signal } : {}),
      ...(init.keepalive ? { keepalive: true } : {}),
    });
  } catch (e) {
    throw init.signal?.aborted ? e : noAnswer(e as Error);
  }
  if (res.ok) return res;
  const parsed = await readBody(res);
  const error = new ApiError(
    res.status,
    errorMessageFrom(parsed, res.status),
    parsed,
    res.headers.get('retry-after'),
  );
  throw PROXY_GAP.has(res.status) && !isPatchError(parsed) ? noAnswer(error) : error;
}

/**
 * The credential ran out (spec/10 § Renewal): renew it once, the renewal the socket also uses,
 * and ask again. A renewal the server refuses signs out like any refusal. A 401 otherwise signs
 * nothing out: only the socket's verdict does, since a REST 401 cannot tell a revoked credential
 * from an expired one on a server too old to name it.
 *
 * A call made before the server had asked this app for proof of its key is asked again once it has.
 */
function renewing<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const credential = credentialPlatform();
  let unproved = false;
  return sendRenewing<T>({
    loadCredential: credential.load,
    send: run,
    isExpired: (e) => {
      if (!(e instanceof ApiError)) return false;
      unproved = (e.body as { error?: unknown } | null)?.error === NEEDS_PROOF_ERROR;
      return unproved || isExpiredAnswer(e.status, e.message);
    },
    renew: async () => {
      if (unproved) {
        await untilConnected(signal);
        return { kind: 'renewed' };
      }
      const outcome = await credential.renew();
      if (outcome.kind !== 'failed') return outcome;
      await untilConnected(signal);
      return { kind: 'renewed' };
    },
    renewalFailed: (outcome) => {
      if (outcome.kind === 'refused') credential.refused(SESSION_EXPIRED, { neverLinked: false });
    },
  });
}

function send<T>(
  path: string,
  init: RequestOptions,
  consume: (res: Response) => Promise<T>,
): Promise<T> {
  const method = init.method ?? 'GET';
  const read = method === 'GET' && init.timeoutMs === undefined;
  // A POST nothing names by an id may have gone through before the link broke: sending it again could do it twice.
  // It fails as not reached, and whoever sent it says so, or holds it itself under an id (the outbox).
  const again = method !== 'POST' || init.repeatable === true;
  return renewing(
    () =>
      checked(path, init, async (i) =>
        read
          ? holdUntilReached(() => attemptWatched(path, i, consume), i.signal)
          : again
            ? consume(await holdUntilReached(() => attempt(path, i), i.signal))
            : consume(await attempt(path, i)),
      ),
    init.signal,
  );
}

/** The answer, its body unread, for a caller that wants bytes or a stream. */
export function requestResponse(path: string, init: RequestOptions = {}): Promise<Response> {
  return send(path, init, async (res) => res);
}

/** The answer's body, parsed as JSON (or the text it is). */
export function request<T>(path: string, init: RequestOptions = {}): Promise<T> {
  return send(path, init, readBody) as Promise<T>;
}

/**
 * As `request`, but an expired credential is not renewed and a request with no answer is not held: for the call
 * that renews it, which the socket's redial waits on, so it fails fast and the redial's backoff is its retry.
 */
export async function requestUnrenewed<T>(path: string, init: RequestOptions = {}): Promise<T> {
  return (await readBody(await attempt(path, init))) as T;
}

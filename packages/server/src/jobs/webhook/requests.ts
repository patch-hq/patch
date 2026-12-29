// The request log (spec/08 § Request log): every request to an address,
// accepted or not, one JSON line each in
// `<dataDir>/webhook-requests/<addressId>/<YYYY-MM-DD>.jsonl` (UTC day).
//
// Read newest first, for one address or a group of them. The log is the only
// record of what a sender really sent, so it keeps the body of a request the
// address did not reject (to 256 KB) and hides only the proof headers. A
// rejected request is anyone's to send, so it is logged without its body.
// Lists cut bodies to 2 KB.
//
// Each address's log is bounded in bytes when it is written: past the bound,
// the oldest requests go. Rejected requests are in files of their own
// (`<YYYY-MM-DD>.rejected.jsonl`) with a smaller bound, so whoever has only the
// address cannot push out what it accepted.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { decodeTime, monotonicFactory } from 'ulid';
import type { Logger } from 'pino';
import {
  WEBHOOK_REQUEST_DEFAULT_LIMIT,
  WebhookRequest,
  type WebhookRequestPage,
  type WebhookRequestQuery,
} from '@patch/wire/jobs';
import { writeAtomic } from '../../shared-settings/index.js';
import { evaluateFilter, filterContext, filterSyntaxError } from '../filter.js';
import { ADDRESS_ID_REGEX } from './addresses.js';

/** Largest body kept in the log. */
export const REQUEST_BODY_KEEP = 256 * 1024;
/** Longest header value kept. */
export const REQUEST_HEADER_KEEP = 2 * 1024;
/** Most headers kept for one request. */
export const REQUEST_HEADERS_KEEP = 100;
/** Largest one address's log grows; past it the oldest requests go until half is left. */
export const REQUEST_LOG_ADDRESS_BYTES = 32 * 1024 * 1024;
/** What its rejected requests may take, as a part of that and beside it. */
const REJECTED_SHARE = 1 / 8;
/** Longest body a list shows. */
export const REQUEST_LIST_BODY = 2 * 1024;
export const MASK = '••••';
export const REQUEST_ID_REGEX = /^r_[0-9A-HJKMNP-TV-Z]{26}$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})(\.rejected)?\.jsonl$/;
/** The files a day's requests are in. */
const filesOf = (day: string): string[] => [`${day}.jsonl`, `${day}.rejected.jsonl`];
const DAY_MS = 86_400_000;

export class RequestQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestQueryError';
  }
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface NewRequest {
  addressId: string;
  at: number;
  outcome: WebhookRequest['outcome'];
  rejected?: WebhookRequest['rejected'];
  signature?: WebhookRequest['signature'];
  method: string;
  /** Lower-cased names; proof headers already shown as `••••`. */
  headers: Record<string, string>;
  /** The bytes received. */
  raw: Buffer;
  reached: WebhookRequest['reached'];
}

/** What a logged body is to a filter: JSON as an object, a form as its fields, anything else the text. */
function payloadOf(r: WebhookRequest): unknown {
  const type = (r.headers['content-type'] ?? '').toLowerCase();
  try {
    if (/json/.test(type)) return JSON.parse(r.body);
    if (type.startsWith('application/x-www-form-urlencoded')) {
      return Object.fromEntries(new URLSearchParams(r.body));
    }
  } catch {
    // A body cut at the limit, or not the JSON it said: the filter reads the text.
  }
  return r.body;
}

export class RequestLog {
  /** Requests that land in the same millisecond keep their arrival order. */
  private readonly nextUlid = monotonicFactory();
  private readonly dir: string;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    dataDir: string,
    private readonly logger: Pick<Logger, 'warn' | 'info' | 'error'>,
    private readonly nowMs: () => number = () => Date.now(),
    /** Days a request is kept. */
    private readonly retentionDays = 30,
    private readonly addressBytes = REQUEST_LOG_ADDRESS_BYTES,
  ) {
    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error(
        `webhooks.requestRetentionDays must be a whole number of days, got ${retentionDays}`,
      );
    }
    this.dir = join(dataDir, 'webhook-requests');
  }

  /** Sweeps now and then daily. */
  start(): void {
    if (this.timer) return;
    this.sweep();
    this.timer = setInterval(() => this.sweep(), DAY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  append(input: NewRequest): WebhookRequest {
    if (!ADDRESS_ID_REGEX.test(input.addressId)) throw new Error('invalid address id');
    const rejected = input.outcome === 'rejected';
    const text = rejected ? '' : input.raw.toString('utf8');
    const entry: WebhookRequest = {
      id: `r_${this.nextUlid(input.at)}`,
      addressId: input.addressId,
      at: input.at,
      outcome: input.outcome,
      ...(input.rejected ? { rejected: input.rejected } : {}),
      ...(input.signature ? { signature: input.signature } : {}),
      method: input.method,
      headers: Object.fromEntries(
        Object.entries(input.headers)
          .slice(0, REQUEST_HEADERS_KEEP)
          .map(([k, v]) => [k.slice(0, REQUEST_HEADER_KEEP), v.slice(0, REQUEST_HEADER_KEEP)]),
      ),
      body: text.slice(0, REQUEST_BODY_KEEP),
      ...(text.length > REQUEST_BODY_KEEP || text.length < input.raw.length
        ? { bodyTruncated: true }
        : {}),
      bodyBytes: input.raw.length,
      reached: input.reached,
    };
    const dir = join(this.dir, input.addressId);
    mkdirSync(dir, { recursive: true });
    const file = filesOf(dayOf(input.at))[rejected ? 1 : 0] as string;
    appendFileSync(join(dir, file), `${JSON.stringify(entry)}\n`, 'utf8');
    this.dropOldest(dir, rejected);
    return entry;
  }

  /** Hold an address's rejected requests, or its others, to their bound: whole days first, then the oldest lines of the day that straddles it. */
  private dropOldest(dir: string, rejected: boolean): void {
    const bound = rejected ? this.addressBytes * REJECTED_SHARE : this.addressBytes;
    const files = readdirSync(dir)
      .filter((name) => DAY_FILE.test(name) && name.endsWith('.rejected.jsonl') === rejected)
      .sort()
      .map((name) => ({ path: join(dir, name), bytes: statSync(join(dir, name)).size }));
    let total = files.reduce((sum, f) => sum + f.bytes, 0);
    if (total <= bound) return;
    const keep = Math.floor(bound / 2);
    let dropped = 0;
    for (const file of files) {
      if (total <= keep) break;
      total -= file.bytes;
      if (total >= keep) {
        rmSync(file.path);
        dropped += file.bytes;
        continue;
      }
      // The newest lines of this file that fit in what the newer files leave.
      const lines = readFileSync(file.path, 'utf8')
        .split('\n')
        .filter((line) => line !== '');
      let keptBytes = 0;
      let from = lines.length;
      while (from > 0) {
        const bytes = Buffer.byteLength(lines[from - 1] as string) + 1;
        if (total + keptBytes + bytes > keep) break;
        keptBytes += bytes;
        from -= 1;
      }
      if (keptBytes === 0) rmSync(file.path);
      else writeFileSync(file.path, `${lines.slice(from).join('\n')}\n`, 'utf8');
      dropped += file.bytes - keptBytes;
      total += keptBytes;
    }
    this.logger.warn(
      { dir, droppedBytes: dropped, boundBytes: bound },
      'webhook-requests: an address reached its log bound, its oldest requests were dropped',
    );
  }

  /** The requests of these addresses matching the query, newest first. */
  async read(
    addresses: { id: string; name: string }[],
    query: WebhookRequestQuery,
    /** What the caller may see of each: applied before the filter, which would otherwise probe it. */
    shown: (r: WebhookRequest) => WebhookRequest = (r) => r,
  ): Promise<WebhookRequestPage> {
    const since = parseSince(query.since);
    if (query.filter !== undefined) {
      const invalid = filterSyntaxError(query.filter);
      if (invalid !== null) throw new RequestQueryError(`invalid JSONata (filter): ${invalid}`);
    }
    const names = new Map(addresses.map((a) => [a.id, a.name]));
    let all: WebhookRequest[] = [];
    for (const a of addresses) all.push(...this.readAddress(a.id, since));
    if (since !== undefined) all = all.filter((r) => r.at > since);
    all = all.map(shown);
    all.sort(newestFirst);
    if (query.filter !== undefined) {
      const kept: WebhookRequest[] = [];
      for (const r of all) {
        const headers = Object.fromEntries(Object.entries(r.headers).filter(([, v]) => v !== MASK));
        try {
          if (await evaluateFilter(query.filter, filterContext(r.at, payloadOf(r), headers))) {
            kept.push(r);
          }
        } catch (err) {
          throw new RequestQueryError((err as Error).message);
        }
      }
      all = kept;
    }
    const total = all.length;
    let start = 0;
    if (query.last === undefined && query.cursor !== undefined) {
      const m = /^(\d+):(r_[0-9A-HJKMNP-TV-Z]{26})$/.exec(query.cursor);
      if (!m) throw new RequestQueryError('cursor is not one this log gave');
      const mark = { at: Number(m[1]), id: m[2] as string };
      start = all.findIndex((r) => newestFirst(r, mark as WebhookRequest) > 0);
      if (start === -1) start = all.length;
    }
    const size = query.last ?? query.limit ?? WEBHOOK_REQUEST_DEFAULT_LIMIT;
    const slice = all.slice(start, start + size);
    const last = slice.at(-1);
    return {
      requests: slice.map((r) => listed(r, names.get(r.addressId))),
      total,
      ...(query.last === undefined && last !== undefined && start + size < total
        ? { nextCursor: `${last.at}:${last.id}` }
        : {}),
    };
  }

  private readAddress(addressId: string, since: number | undefined): WebhookRequest[] {
    const dir = join(this.dir, addressId);
    if (!existsSync(dir)) return [];
    const out: WebhookRequest[] = [];
    for (const name of readdirSync(dir)) {
      const m = DAY_FILE.exec(name);
      if (!m) continue;
      // A file whose whole day ends before `since` has nothing newer in it.
      if (since !== undefined && Date.parse(`${m[1]}T00:00:00Z`) + DAY_MS <= since) continue;
      out.push(...this.readFile(join(dir, name)));
    }
    return out;
  }

  private readFile(path: string): WebhookRequest[] {
    const out: WebhookRequest[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line === '') continue;
      try {
        const parsed = WebhookRequest.safeParse(JSON.parse(line));
        if (parsed.success) out.push(parsed.data);
        else this.logger.warn({ path }, 'webhook-requests: line fails the schema, skipped');
      } catch {
        this.logger.warn({ path }, 'webhook-requests: malformed line, skipped');
      }
    }
    return out;
  }

  /** How many requests an address has taken since `since` (a UTC day start). */
  countSince(addressId: string, since: number): number {
    return filesOf(dayOf(since))
      .map((name) => join(this.dir, addressId, name))
      .filter((file) => existsSync(file))
      .flatMap((file) => readFileSync(file, 'utf8').split('\n'))
      .filter((l) => l !== '').length;
  }

  /** One request in full, or null. */
  get(id: string): WebhookRequest | null {
    if (!REQUEST_ID_REGEX.test(id)) return null;
    const day = dayOf(decodeTime(id.slice(2)));
    if (!existsSync(this.dir)) return null;
    for (const addressId of readdirSync(this.dir)) {
      for (const name of filesOf(day)) {
        const file = join(this.dir, addressId, name);
        const found = existsSync(file) ? this.readFile(file).find((r) => r.id === id) : undefined;
        if (found) return found;
      }
    }
    return null;
  }

  /** Forget an address's requests with the address. */
  removeAddress(addressId: string): void {
    if (!ADDRESS_ID_REGEX.test(addressId)) return;
    rmSync(join(this.dir, addressId), { recursive: true, force: true });
  }

  /** Write every request of an address again as `change` makes it. */
  rewrite(addressId: string, change: (r: WebhookRequest) => WebhookRequest): void {
    const dir = join(this.dir, addressId);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!DAY_FILE.test(name)) continue;
      const path = join(dir, name);
      const lines = this.readFile(path).map((r) => `${JSON.stringify(change(r))}\n`);
      writeAtomic(path, lines.join(''));
    }
  }

  /** Remove what is older than the retention. Returns how many lines went. */
  sweep(): number {
    if (!existsSync(this.dir)) return 0;
    const cutoff = this.nowMs() - this.retentionDays * DAY_MS;
    const cutoffDay = dayOf(cutoff);
    let removed = 0;
    for (const addressId of readdirSync(this.dir)) {
      const dir = join(this.dir, addressId);
      let files: string[];
      try {
        files = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of files) {
        const m = DAY_FILE.exec(name);
        if (!m || (m[1] as string) > cutoffDay) continue;
        const path = join(dir, name);
        const entries = this.readFile(path);
        const keep = entries.filter((r) => r.at >= cutoff);
        removed += entries.length - keep.length;
        if (keep.length === 0) rmSync(path);
        else if (keep.length < entries.length) {
          writeFileSync(path, keep.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
        }
      }
      if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
    }
    if (removed > 0) this.logger.info({ removed }, 'webhook-requests: retention sweep');
    return removed;
  }
}

function parseSince(since: WebhookRequestQuery['since']): number | undefined {
  if (since === undefined) return undefined;
  const ms =
    typeof since === 'number' ? since : /^\d+$/.test(since) ? Number(since) : Date.parse(since);
  if (!Number.isFinite(ms)) throw new RequestQueryError(`since is not a time: ${String(since)}`);
  return ms;
}

const newestFirst = (a: WebhookRequest, b: WebhookRequest): number =>
  b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** A request as a list shows it: the body cut to 2 KB. */
export function listed(r: WebhookRequest, addressName: string | undefined): WebhookRequest {
  const cut = r.body.length > REQUEST_LIST_BODY;
  return {
    ...r,
    ...(addressName !== undefined ? { addressName } : {}),
    body: cut ? r.body.slice(0, REQUEST_LIST_BODY) : r.body,
    ...(cut || r.bodyTruncated ? { bodyTruncated: true } : {}),
  };
}

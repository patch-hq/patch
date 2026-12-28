// The deliveries an address has taken, remembered until each would be refused
// as stale, so one sent again is not taken twice (spec/08 § Replay). One file
// per address at `<dataDir>/webhook-deliveries/<id>.jsonl`, a line per delivery.
//
// Nothing sweeps it: a write drops what has run out, and the file is written
// again without those lines once they outnumber the ones still held.

import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { replayOf, type WebhookCheck } from '@patch/wire/jobs';
import { readSource, type WebhookRequest } from './source.js';

/** Most deliveries one address holds at once. Past it a new one is refused, never taken unremembered. */
export const DELIVERY_MEMORY_CAP = 10_000;

export interface Delivery {
  key: string;
  /** Epoch ms after which the check itself refuses this delivery as stale. */
  until: number;
}

type Signature = Extract<WebhookCheck, { type: 'signature' }>;
/** A check `replayOf` calls `remembered`. */
type Remembering = Signature & Required<Pick<Signature, 'timestamp' | 'tolerance'>>;

/**
 * What names a request as one delivery, for a check that can tell (`replayOf`).
 * The sender's id when it signs one, so its own retry of an event is the same
 * delivery; otherwise the timestamp and body, with the method and URL only when
 * the signature covers them. A value the caller could change would let a copy
 * pass as new.
 */
export function deliveryOf(check: WebhookCheck, req: WebhookRequest): Delivery | undefined {
  if (replayOf(check) === 'undetectable') return undefined;
  const { timestamp, tolerance, id, content } = check as Remembering;
  const stamp = readSource(timestamp.source, req) as string;
  const sentAt = Number(stamp) * (timestamp.unit === 'seconds' ? 1000 : 1);
  const signedId = id && content?.includes('{id}') ? readSource(id, req) : undefined;
  const hash = createHash('sha256');
  if (signedId !== undefined) hash.update(`id\n${signedId}`);
  else {
    if (content?.includes('{method}')) hash.update(`method\n${req.method}\n`);
    if (content?.includes('{url}')) hash.update(`url\n${req.url}\n`);
    hash.update(`${stamp}\n`).update(req.raw);
  }
  return { key: hash.digest('base64url'), until: sentAt + tolerance * 1000 };
}

interface Held {
  /** Key to the time it runs out. */
  live: Map<string, number>;
  /** Lines in the file, run-out ones included. */
  lines: number;
  /** The file, open for appending for as long as the address is held. */
  fd: number;
}

const line = (key: string, until: number): string => `${JSON.stringify([key, until])}\n`;

export class DeliveryMemory {
  private readonly dir: string;
  private readonly held = new Map<string, Held>();

  constructor(
    dataDir: string,
    private readonly logger: Pick<Logger, 'error'>,
    private readonly nowMs: () => number,
  ) {
    this.dir = join(dataDir, 'webhook-deliveries');
    mkdirSync(this.dir, { recursive: true });
  }

  /** Take a delivery that passed its address's check: `new` and now remembered, a `duplicate` of one still held, or `full`. */
  remember(addressId: string, delivery: Delivery): 'new' | 'duplicate' | 'full' {
    const held = this.of(addressId);
    const now = this.nowMs();
    if ((held.live.get(delivery.key) ?? 0) > now) return 'duplicate';
    for (const [key, until] of held.live) if (until <= now) held.live.delete(key);
    if (held.live.size >= DELIVERY_MEMORY_CAP) return 'full';
    held.live.set(delivery.key, delivery.until);
    if (held.lines >= 2 * held.live.size + 64) {
      const path = this.pathOf(addressId);
      const tmp = `${path}.tmp-${process.pid}`;
      writeFileSync(tmp, [...held.live].map(([k, u]) => line(k, u)).join(''), 'utf8');
      renameSync(tmp, path);
      closeSync(held.fd);
      held.fd = openSync(path, 'a');
      held.lines = held.live.size;
    } else {
      writeSync(held.fd, line(delivery.key, delivery.until));
      held.lines += 1;
    }
    return 'new';
  }

  /** The address is gone, and what it remembered with it. */
  forget(addressId: string): void {
    const held = this.held.get(addressId);
    if (held) closeSync(held.fd);
    this.held.delete(addressId);
    rmSync(this.pathOf(addressId), { force: true });
  }

  private pathOf(addressId: string): string {
    return join(this.dir, `${addressId}.jsonl`);
  }

  private of(addressId: string): Held {
    const known = this.held.get(addressId);
    if (known) return known;
    const path = this.pathOf(addressId);
    const live = new Map<string, number>();
    let lines = 0;
    for (const text of existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []) {
      if (text === '') continue;
      lines += 1;
      try {
        const [key, until] = JSON.parse(text) as [string, number];
        live.set(key, until);
      } catch {
        // A line cut short by a crash mid-write. That one delivery is not remembered; the rest are.
        this.logger.error({ addressId, path }, 'webhook deliveries: unreadable line, skipped');
      }
    }
    const held = { live, lines, fd: openSync(path, 'a') };
    this.held.set(addressId, held);
    return held;
  }
}

import { randomBytes } from 'node:crypto';
import type { CheckOutcome, CheckPendingRequest } from '@patch/wire';
import type { NewKey } from './devices.js';

export const REQUEST_LIFE_MS = 5 * 60_000;
export const MAX_REQUESTS = 20;

export interface JoinRequest {
  id: string;
  surfaceId: string;
  label: string;
  key: NewKey;
  expiresAt: number;
}

/** Devices waiting to be allowed to approve. Held in memory: a restart makes a device ask again. */
export class JoinRequests {
  private readonly waiting = new Map<string, JoinRequest>();

  constructor(
    private readonly now: () => number,
    private readonly resolved: (id: string, outcome: CheckOutcome) => void,
  ) {}

  add(surfaceId: string, label: string, key: NewKey): JoinRequest | 'too_many' {
    this.sweep();
    for (const old of [...this.waiting.values()]) {
      if (old.surfaceId === surfaceId) this.end(old.id, 'denied');
    }
    if (this.waiting.size >= MAX_REQUESTS) return 'too_many';
    const request: JoinRequest = {
      id: randomBytes(12).toString('base64url'),
      surfaceId,
      label,
      key,
      expiresAt: this.now() + REQUEST_LIFE_MS,
    };
    this.waiting.set(request.id, request);
    return request;
  }

  get(id: string): JoinRequest | undefined {
    this.sweep();
    return this.waiting.get(id);
  }

  list(): CheckPendingRequest[] {
    this.sweep();
    return [...this.waiting.values()].map(({ id, label, key, expiresAt }) => ({
      id,
      label,
      kind: key.kind,
      expiresAt,
    }));
  }

  end(id: string, outcome: CheckOutcome): boolean {
    if (!this.waiting.delete(id)) return false;
    this.resolved(id, outcome);
    return true;
  }

  endAll(): void {
    for (const id of [...this.waiting.keys()]) this.end(id, 'denied');
  }

  private sweep(): void {
    for (const r of [...this.waiting.values()])
      if (r.expiresAt <= this.now()) this.end(r.id, 'expired');
  }
}

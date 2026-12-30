import { randomBytes } from 'node:crypto';

import { CHALLENGE_LIFE_MS } from '@patch/wire';

export { CHALLENGE_LIFE_MS };
export const MAX_CHALLENGES_PER_SURFACE = 5;

export interface Issued {
  id: string;
  nonce: string;
  surfaceId: string;
  expiresAt: number;
}

/** What the server has asked a device to sign. The message itself is rebuilt from the request when the proof arrives. */
export class Challenges {
  private readonly open = new Map<string, Issued>();

  constructor(private readonly now: () => number) {}

  issue(surfaceId: string): Issued {
    this.sweep();
    const mine = [...this.open.values()].filter((c) => c.surfaceId === surfaceId);
    for (const old of mine.slice(0, Math.max(0, mine.length + 1 - MAX_CHALLENGES_PER_SURFACE))) {
      this.open.delete(old.id);
    }
    const issued: Issued = {
      id: randomBytes(12).toString('base64url'),
      nonce: randomBytes(32).toString('base64url'),
      surfaceId,
      expiresAt: this.now() + CHALLENGE_LIFE_MS,
    };
    this.open.set(issued.id, issued);
    return issued;
  }

  /** Takes it out whatever happens next: a challenge is tried once. */
  take(id: string, surfaceId: string): Issued | undefined {
    const found = this.open.get(id);
    this.open.delete(id);
    return found && found.surfaceId === surfaceId && found.expiresAt > this.now()
      ? found
      : undefined;
  }

  clear(): void {
    this.open.clear();
  }

  private sweep(): void {
    for (const [id, c] of this.open) if (c.expiresAt <= this.now()) this.open.delete(id);
  }
}

// A stand-in for the server's device check (spec/10 § Device check) behind a page's `/api/check/*` calls. It makes
// challenges the way the server does and judges every proof with the server's own verification, so what a browser
// sends is held to the real thing. Several pages share one: each is a device.

import { createHash, randomUUID } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import type { CheckChallenge } from '@patch/wire';
import {
  assertionHolds,
  registrationHolds,
  type Passkey,
} from '../../../server/src/check/verify.js';

interface Made {
  challenge: CheckChallenge;
  surface: string;
}
export class CheckServer {
  required = true;
  readonly devices = new Map<string, Passkey>();
  private readonly made = new Map<string, Made>();

  private challenge(surface: string, text: string): CheckChallenge {
    const id = randomUUID();
    const message = `patch-check 1\nchallenge ${id}\n${text}`;
    const challenge: CheckChallenge = {
      id,
      message,
      expiresAt: Date.now() + 60_000,
      webauthn: {
        challenge: createHash('sha256').update(message).digest('base64url'),
        userId: createHash('sha256').update(surface).digest('base64url'),
        userName: surface,
      },
    };
    this.made.set(id, { challenge, surface });
    return challenge;
  }

  /** Judge a proof the way the server does; the key it carries is kept only when the proof holds. */
  async verify(surface: string, proof: Record<string, unknown>): Promise<'ok' | string> {
    const made = this.made.get(String(proof['id']));
    this.made.delete(String(proof['id']));
    if (!made || made.surface !== surface || Date.now() > made.challenge.expiresAt) return 'gone';
    if ('registration' in proof) {
      const key = await registrationHolds(
        proof['registration'] as never,
        made.challenge.webauthn.challenge,
      );
      if ('reason' in key) return key.reason;
      this.devices.set(surface, {
        ...key,
        surfaceId: surface,
        label: surface,
        addedAt: 1,
      } as Passkey);
      return 'ok';
    }
    const row = this.devices.get(surface);
    if (!row) return 'unknown device';
    const held = await assertionHolds(
      row,
      proof['assertion'] as never,
      made.challenge.webauthn.challenge,
    );
    if ('reason' in held) return held.reason;
    row.counter = held.counter;
    return 'ok';
  }

  /** Attach a device: its calls to `/api/check/*` are answered here. */
  async attach(context: BrowserContext, surface: string): Promise<void> {
    await context.route('**/api/check/**', async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const body =
        req.method() === 'POST' ? (req.postDataJSON() as Record<string, unknown> | null) : null;
      const json = (data: unknown, status = 200) => route.fulfill({ status, json: data });
      if (path === '/api/check/state') {
        return json({
          protocol: 34,
          required: this.required,
          setUp: false,
          broken: false,
          enrolled: this.devices.has(surface),
          devices: [...this.devices.values()].map((d) => ({
            surfaceId: d.surfaceId,
            kind: 'webauthn',
            label: d.label,
            addedAt: 1,
          })),
          requests: [],
        });
      }
      if (path === '/api/check/challenge') {
        return json({ required: true, ...this.challenge(surface, `for ${String(body?.['for'])}`) });
      }
      return json({ error: 'not_found', message: path }, 404);
    });
  }
}

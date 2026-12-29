// A stand-in for the server's device check (spec/10 § Device check) behind a page's `/api/check/*` calls. It makes
// challenges the way the server does and judges every proof with the server's own verification, so what a browser
// sends is held to the real thing. Several pages share one: each is a device.

import { createHash, randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import type { CheckChallenge } from '@patch/wire';
import {
  assertionHolds,
  registrationHolds,
  type Passkey,
} from '../../../server/src/check/verify.js';

type Key = Awaited<ReturnType<typeof registrationHolds>>;
interface Made {
  challenge: CheckChallenge;
  surface: string;
}
interface Waiting {
  id: string;
  surface: string;
  label: string;
  key: Extract<Key, { kind: 'webauthn' }>;
}

export class CheckServer {
  required = true;
  setUp = false;
  readonly devices = new Map<string, Passkey>();
  private readonly made = new Map<string, Made>();
  private readonly waiting: Waiting[] = [];
  private readonly pages = new Map<string, Page>();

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
      if (this.setUp) return 'unknown device';
      this.devices.set(surface, {
        ...key,
        surfaceId: surface,
        label: surface,
        addedAt: 1,
      } as Passkey);
      this.setUp = true;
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
  async attach(context: BrowserContext, page: Page, surface: string): Promise<void> {
    this.pages.set(surface, page);
    await context.route('**/api/check/**', async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const body =
        req.method() === 'POST' ? (req.postDataJSON() as Record<string, unknown> | null) : null;
      const json = (data: unknown, status = 200) => route.fulfill({ status, json: data });
      if (path === '/api/check/state') {
        return json({
          protocol: 33,
          required: this.required,
          setUp: this.setUp,
          broken: false,
          enrolled: this.devices.has(surface),
          devices: [...this.devices.values()].map((d) => ({
            surfaceId: d.surfaceId,
            kind: 'webauthn',
            label: d.label,
            addedAt: 1,
          })),
          requests: this.waiting.map((w) => ({
            id: w.id,
            label: w.label,
            kind: 'webauthn',
            expiresAt: Date.now() + 300_000,
          })),
        });
      }
      if (path === '/api/check/challenge') {
        return json({ required: true, ...this.challenge(surface, `for ${String(body?.['for'])}`) });
      }
      if (path === '/api/check/requests') {
        const proof = body!['proof'] as Record<string, unknown>;
        const made = this.made.get(String(proof['id']));
        const key =
          made && made.surface === surface
            ? await registrationHolds(
                proof['registration'] as never,
                made.challenge.webauthn.challenge,
              )
            : { reason: 'gone' };
        this.made.delete(String(proof['id']));
        if ('reason' in key) return json({ error: 'check_failed', message: key.reason }, 403);
        const w: Waiting = {
          id: randomUUID(),
          surface,
          label: String(body!['label']),
          key: key as Waiting['key'],
        };
        this.waiting.push(w);
        for (const [s, p] of this.pages) {
          if (s !== surface)
            await p.evaluate(
              (e) =>
                (
                  window as never as { __check: { deviceRequested(e: unknown): void } }
                ).__check.deviceRequested(e),
              { id: w.id, label: w.label, kind: 'webauthn', expiresAt: Date.now() + 300_000 },
            );
        }
        return json({ id: w.id, expiresAt: Date.now() + 300_000 });
      }
      const m = /^\/api\/check\/requests\/([^/]+)\/(allow|deny)$/.exec(path);
      if (m) {
        const w = this.waiting.find((x) => x.id === m[1]);
        if (!w) return json({ error: 'not_found', message: 'no such request' }, 404);
        if (m[2] === 'allow') {
          const header = req.headers()['x-patch-check'];
          if (!header)
            return json(
              {
                error: 'check_required',
                message: 'x',
                challenge: this.challenge(surface, 'for route'),
              },
              403,
            );
          const held = await this.verify(
            surface,
            JSON.parse(Buffer.from(header, 'base64url').toString()) as Record<string, unknown>,
          );
          if (held !== 'ok')
            return json(
              { error: 'check_failed', message: 'Not approved: the check did not hold.' },
              403,
            );
          this.devices.set(w.surface, {
            ...w.key,
            surfaceId: w.surface,
            label: w.label,
            addedAt: 1,
          } as Passkey);
        }
        this.waiting.splice(this.waiting.indexOf(w), 1);
        const outcome = m[2] === 'allow' ? 'allowed' : 'denied';
        for (const p of this.pages.values()) {
          await p.evaluate(
            ([id, o]) =>
              (
                window as never as { __check: { deviceResolved(i: string, o: string): void } }
              ).__check.deviceResolved(id!, o!),
            [w.id, outcome],
          );
        }
        return json({ ok: true });
      }
      return json({ error: 'not_found', message: path }, 404);
    });
  }
}

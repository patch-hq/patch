// Sign-in requests survive a server restart (spec/10 § Sign-in by approval).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SignInContext } from '@patch/wire';
import { SignInRequestStore, SIGNIN_REQUEST_TTL_MS } from '../src/signin-requests.js';

const CTX: SignInContext = { relation: 'unknown', requestedAt: 1000, note: 'test' };

describe('sign-in requests across a restart', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-signin-persist-'));
    file = join(dir, 'signin-requests.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a request opened before the restart can be approved and redeemed after it', () => {
    const before = new SignInRequestStore({ file, nowMs: () => 1000 });
    const { request, secret } = before.create('Mac', 'dev-1', 'web', CTX, 'direct|a', 1000);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const after = new SignInRequestStore({ file, nowMs: () => 1000 });
    expect(after.pending(2000).map((r) => r.id)).toEqual([request.id]);
    const { code } = after.approve(request.id, 2000)!;
    // Whoever reads the file has neither of the two things a sign-in takes.
    const saved = readFileSync(file, 'utf8');
    expect(saved).toContain(request.id);
    expect(saved).not.toContain(secret);
    expect(saved).not.toContain(code);
    // A second restart keeps the approval, and the asking device's secret still works.
    const third = new SignInRequestStore({ file, nowMs: () => 1000 });
    expect(third.stateFor(request.id, secret, 3000)).toBe('approved');
    expect(third.redeem(request.id, secret, code, 3000)).toMatchObject({ ok: true });
    expect(
      new SignInRequestStore({ file, nowMs: () => 1000 }).get(request.id, 3000),
    ).toBeUndefined();
  });

  it('keeps wrong-code attempts across a restart', () => {
    const a = new SignInRequestStore({ file, nowMs: () => 1000 });
    const { request, secret } = a.create('Mac', 'dev-1', 'web', CTX, 'direct|a', 1000);
    a.approve(request.id, 1000);
    a.redeem(request.id, secret, '000x00', 1000);
    expect(
      new SignInRequestStore({ file, nowMs: () => 1000 }).get(request.id, 1000)?.attempts,
    ).toBe(1);
  });

  it('drops an expired request on load', () => {
    const a = new SignInRequestStore({ file, nowMs: () => 1000 });
    const { request } = a.create('Mac', 'dev-1', 'web', CTX, 'direct|a', 1000);
    const later = 1000 + SIGNIN_REQUEST_TTL_MS + 120_000;
    const b = new SignInRequestStore({ file, nowMs: () => later });
    expect(b.get(request.id, later)).toBeUndefined();
  });

  it('drops a request saved with a context this release cannot show', () => {
    const a = new SignInRequestStore({ file, nowMs: () => 1000 });
    const { request } = a.create('Mac', 'dev-1', 'web', CTX, 'direct|a', 1000);
    writeFileSync(
      file,
      JSON.stringify([
        { ...request, context: { requestedAt: 1000, ip: '203.0.113.7', place: null } },
      ]),
    );
    expect(new SignInRequestStore({ file, nowMs: () => 1000 }).pending(2000)).toEqual([]);
  });

  it('a corrupt file starts empty and logs, without throwing', () => {
    writeFileSync(file, '{not json');
    const logger = { error: vi.fn() } as never;
    const store = new SignInRequestStore({ file, logger });
    expect(store.pending(Date.now())).toEqual([]);
    expect((logger as { error: ReturnType<typeof vi.fn> }).error).toHaveBeenCalledTimes(1);
    // and it still works and rewrites the file
    store.create('Mac', 'dev-1', 'web', CTX, 'direct|a', Date.now());
    expect(new SignInRequestStore({ file, nowMs: () => 1000 }).pending(Date.now())).toHaveLength(1);
  });
});

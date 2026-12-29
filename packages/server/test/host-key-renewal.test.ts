// A host's credential is replaced as it ages, for a host that signs its hello with the key it registered
// (spec/10 § Renewal). A copy of the credential is then dead; a host that cannot sign is let in as before.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import type WebSocket from 'ws';
import { generateUserKeypair, mintDaemonKey, signHostProof, verifyDaemonKey } from '@patch/auth';
import { WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { Registry } from '../src/registry.js';
import { HOST_CONN, HostHello } from '../src/ws/host-hello.js';

const NOW = 1_800_000_000;
const DAY = 24 * 60 * 60;
const log = pino({ level: 'silent' });

describe('a host credential', () => {
  const account = generateUserKeypair(() => new Uint8Array(32).fill(1));
  const machine = generateUserKeypair(() => new Uint8Array(32).fill(2));
  let dir: string;
  let registry: Registry;
  let hosts: HostHello;
  let registered: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-host-renewal-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    registry.setDaemonKey({ hostId: 'h1', publicKey: machine.publicKey, issuedAt: NOW });
    registered = await mintDaemonKey({
      userPrivateKey: account.privateKey,
      hostId: 'h1',
      label: 'box',
      now: NOW,
    });
    hosts = new HostHello({
      registry,
      reports: { roster: () => [] },
      hostPresence: { whileReplacing: (_id, fn) => fn() },
      attachHost: () => undefined,
    });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A hello at `now`, signed by `signer` when there is one: whether it was let in, and what it was given. */
  const hello = async (auth: string, now: number, signer?: { privateKey: string }) => {
    const sent: { type: string; hostCredential?: string }[] = [];
    const socket = {
      OPEN: 1,
      readyState: 3,
      send: (text: string) => sent.push(JSON.parse(text)),
      close: () => undefined,
    } as unknown as WebSocket;
    const event = {
      type: 'hello',
      clientType: 'host',
      clientVersion: '1.0.0',
      auth,
      protocol: WIRE_PROTOCOL_VERSION,
      outboxEpoch: 'e',
      ...(signer ? { hostProof: signHostProof(auth, signer.privateKey, now) } : {}),
    } as Extract<WireEvent, { type: 'hello' }>;
    const who = { accountId: account.publicKey, userPublicKey: account.publicKey };
    const conn = await hosts.hello(socket, event, who, now, log);
    return {
      letIn: conn === HOST_CONN,
      fresh: sent.find((f) => f.type === 'auth.ok')?.hostCredential,
    };
  };

  it('is renewed for the host, and a copy of the old one is then refused', async () => {
    const first = await hello(registered, NOW + DAY, machine);
    expect(first.letIn).toBe(true);
    const claims = await verifyDaemonKey(first.fresh!, {
      userPublicKey: account.publicKey,
      now: NOW + DAY,
    });
    expect(claims).toMatchObject({ daemon_id: 'h1', label: 'box', exp: NOW + 91 * DAY });

    // Until the host comes back with it, the old one stands: it may not have been saved.
    expect((await hello(registered, NOW + DAY + 1)).letIn).toBe(true);
    expect(await hello(first.fresh!, NOW + DAY + 2, machine)).toEqual({
      letIn: true,
      fresh: undefined,
    });
    expect((await hello(registered, NOW + DAY + 3)).letIn).toBe(false);
  });

  it('is renewed for nobody else: a copy with no signature, or another key, gets none and dies in time', async () => {
    const thief = generateUserKeypair(() => new Uint8Array(32).fill(3));
    expect(await hello(registered, NOW + DAY, thief)).toEqual({ letIn: true, fresh: undefined });
    const { fresh } = await hello(registered, NOW + DAY, machine);
    expect(await hello(fresh!, NOW + 90 * DAY)).toEqual({ letIn: true, fresh: undefined });
    expect((await hello(fresh!, NOW + 92 * DAY)).letIn).toBe(false);
    expect((await hello(fresh!, NOW + 92 * DAY, thief)).letIn).toBe(false);
  });

  it('never locks its own host out: run out, or put back from a backup, it is renewed on the next hello', async () => {
    const { fresh } = await hello(registered, NOW + DAY, machine);
    const late = await hello(fresh!, NOW + 400 * DAY, machine);
    expect(late).toEqual({ letIn: true, fresh: expect.any(String) });
    await hello(late.fresh!, NOW + 400 * DAY + 1, machine);
    expect(await hello(registered, NOW + 400 * DAY + 2, machine)).toEqual({
      letIn: true,
      fresh: expect.any(String),
    });
  });

  it('of a build that signs nothing works for as long as it did', async () => {
    expect(await hello(registered, NOW + 1000 * DAY)).toEqual({ letIn: true, fresh: undefined });
  });

  it('of a removed host is refused, signed or not', async () => {
    registry.removeHost('h1');
    expect(await hello(registered, NOW + DAY, machine)).toEqual({ letIn: false, fresh: undefined });
  });
});

// spec/07 § A call is a record, end to end: a REAL host keeps the calls, the REAL
// server passes records and commands, and surfaces are told the same thing. The
// host has no audio sessions here, so the calls are direct ones, and an agent's
// ringing call.

import { describe, it, expect, afterEach } from 'vitest';
import type { CallRecord } from '@patch/wire';
import type { WireTestClient } from '@patch/wire/test-client';
import { startHarness, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

const nextRecord = (
  client: WireTestClient,
  state: CallRecord['state'],
  callId?: string,
): Promise<CallRecord> =>
  client
    .waitFor(
      'call.record',
      (e) => e.record.state === state && (callId === undefined || e.record.callId === callId),
      4000,
    )
    .then((e) => e.record);

async function spawn(harness: E2EHarness, jwt: string): Promise<string> {
  const res = await harness.built.app.inject({
    method: 'POST',
    url: '/api/chats',
    headers: { authorization: `Bearer ${jwt}` },
    payload: { hostId: harness.hostId, folder: harness.folder },
  });
  expect(res.statusCode).toBe(202);
  return (res.json() as { chatId: string }).chatId;
}

/** A host, two surfaces on it, and a chat to call on. */
async function setup(opts: Parameters<typeof startHarness>[0] = {}) {
  h = await startHarness(opts);
  const jwt = await h.mintSurface('srf-call-a');
  const a = await h.connectSurface('srf-call-a');
  const b = await h.connectSurface('srf-call-b');
  const chatId = await spawn(h, jwt);
  await until(
    async () => (await h!.built.chatState.open(chatId)) !== undefined,
    3000,
    'chat known',
  );
  let n = 0;
  const command = (client: WireTestClient, c: Record<string, unknown>): void =>
    client.send({ type: 'call.command', requestId: `r${++n}`, ...c } as never);
  return { a, b, chatId, command, host: h };
}

describe('e2e: calls', () => {
  it('two surfaces are told the same call, and the same changes to it', async () => {
    const { a, b, chatId, command } = await setup();
    const onA = nextRecord(a, 'connecting');
    const onB = nextRecord(b, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const [ra, rb] = await Promise.all([onA, onB]);
    expect(rb).toEqual(ra);
    expect(ra).toMatchObject({ chatId, kind: 'direct', surfaceId: 'srf-call-a' });
    await a.close();
    await b.close();
  });

  it('moves to the surface that asks, and the one that held it is told', async () => {
    const { a, b, chatId, command } = await setup();
    const started = nextRecord(a, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const moved = a.waitFor('call.record', (e) => e.record.surfaceId === 'srf-call-b', 4000);
    command(b, { op: 'move', callId: call.callId });
    expect((await moved).record).toMatchObject({ callId: call.callId, state: 'connecting' });
    await a.close();
    await b.close();
  });

  it('is ended by a surface that does not hold it', async () => {
    const { a, b, chatId, command, host } = await setup();
    const started = nextRecord(a, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const ended = nextRecord(a, 'ended', call.callId);
    command(b, { op: 'end', callId: call.callId });
    expect(await ended).toMatchObject({ endReason: 'ended_by_user' });
    expect(host.calls.snapshot()).toEqual([]);
    await a.close();
    await b.close();
  });

  it('pauses with its reason, and resumes', async () => {
    const { a, b, chatId, command } = await setup();
    const started = nextRecord(a, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const paused = nextRecord(b, 'paused');
    command(a, { op: 'pause', callId: call.callId, pauseReason: 'headphones' });
    expect(await paused).toMatchObject({ pauseReason: 'headphones' });
    const resumed = nextRecord(b, 'connecting');
    command(a, { op: 'resume', callId: call.callId });
    expect((await resumed).callId).toBe(call.callId);
    await a.close();
    await b.close();
  });

  it('loses its line when its holder goes, and ends once nobody redials', async () => {
    const { a, b, chatId, command } = await setup({ calls: { resumeWindowMs: 300 } });
    const started = nextRecord(b, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const lost = nextRecord(b, 'lost', call.callId);
    await a.close();
    expect(await lost).toMatchObject({ callId: call.callId, surfaceId: 'srf-call-a' });
    expect(await nextRecord(b, 'ended', call.callId)).toMatchObject({ endReason: 'line_lost' });
    await b.close();
  });

  it('is kept as lost when its holder reloads, so the holder can redial it', async () => {
    const { a, b, chatId, command, host } = await setup({ calls: { resumeWindowMs: 5000 } });
    const started = nextRecord(b, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const lost = nextRecord(b, 'lost', call.callId);
    await a.close();
    await lost;
    const reloaded = await host.connectSurface('srf-call-a');
    expect(host.calls.get(call.callId)).toMatchObject({ state: 'lost', surfaceId: 'srf-call-a' });
    await reloaded.close();
    await b.close();
  });

  it('survives its host restarting as the same call, and ends as host_restarted once the window passes', async () => {
    const { a, b, chatId, command, host } = await setup({ calls: { resumeWindowMs: 1500 } });
    const started = nextRecord(a, 'connecting');
    command(a, { op: 'start', chatId, kind: 'direct' });
    const call = await started;
    const told = b.waitFor(
      'call.set',
      (e) => e.records.some((r) => r.callId === call.callId),
      6000,
    );
    await host.restartHost();
    const set = await told;
    expect(set.records.find((r) => r.callId === call.callId)).toMatchObject({
      state: 'lost',
      surfaceId: 'srf-call-a',
    });
    expect(await nextRecord(b, 'ended', call.callId)).toMatchObject({
      endReason: 'host_restarted',
    });
    await a.close();
    await b.close();
  });

  describe('an agent calling', () => {
    const ring = async (harness: E2EHarness, chatId: string, message: string) =>
      harness.built.callOrchestrator.startCall({ type: 'patch.call', chatId, message });

    it('rings every surface that rings, and the first to accept holds it', async () => {
      const { a, b, chatId, command, host } = await setup();
      const ringsA = nextRecord(a, 'ringing');
      const ringsB = nextRecord(b, 'ringing');
      const callId = await ring(host, chatId, 'pick up');
      expect(await ringsA).toMatchObject({ callId, message: 'pick up', surfaceId: null });
      await ringsB;
      const held = nextRecord(b, 'connecting', callId);
      command(a, { op: 'accept', callId });
      expect(await held).toMatchObject({ surfaceId: 'srf-call-a' });
      command(b, { op: 'accept', callId });
      await new Promise((r) => setTimeout(r, 100));
      expect(host.calls.get(callId)).toMatchObject({ surfaceId: 'srf-call-a' });
      await a.close();
      await b.close();
    });

    it('is missed when nobody answers in time', async () => {
      const { a, chatId, host } = await setup({ calls: { ringMs: 200 } });
      const callId = await ring(host, chatId, 'pick up');
      expect(await nextRecord(a, 'ended', callId)).toMatchObject({ endReason: 'unanswered' });
      await a.close();
    });
  });
});

// A failed turn retried as a fork, then more messages (one a voice hand-off): everything after the
// fork runs in the fork's session and is written to the fork's track, never the root's.
// Production incident 2026-12-12: the follow-ups were refused as "history would be written to the
// root track but the chat's active track is the fork", the chat stuck "errored" with a spinner.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';
import { readBack } from './helpers/readBack.js';
import { refused } from './support/refused.js';

const silent = pino({ level: 'silent' });

function trackOf(daemon: Daemon, chatId: string, seq: number): string | undefined {
  const log = (
    daemon as unknown as {
      chatLog: { read(c: string): Iterable<{ branchId: string; seq: number }> };
    }
  ).chatLog;
  for (const r of log.read(chatId)) if (r.seq === seq) return r.branchId;
  return undefined;
}

function setup(gate?: { call: number; open: Promise<void> }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-fork-retry-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-fork-retry-folder-')));
  const events: WireEvent[] = [];
  const runs: Array<{ prompt: string; resume?: string; fork?: unknown; session: string }> = [];
  let n = 0;
  const backend: SdkBackend = withSessions({
    run: (o: SdkRunOptions): AsyncGenerator<SdkEnvelope> => {
      const call = ++n;
      const session = o.fork
        ? `fork-session-${call}`
        : (o.resumeSessionId ?? `root-session-${call}`);
      runs.push({
        prompt: o.prompt,
        ...(o.resumeSessionId !== undefined ? { resume: o.resumeSessionId } : {}),
        ...(o.fork ? { fork: o.fork } : {}),
        session,
      });
      async function* gen(): AsyncGenerator<SdkEnvelope> {
        if (call === 2) throw refused('provider fell over');
        if (gate?.call === call) await gate.open;
        yield { type: 'result', sessionId: session, content: `reply to ${o.prompt}`, raw: {} };
      }
      return gen();
    },
  });
  let id = 0;
  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: backend,
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
  });
  return { daemon, events, folder, metaStore, runs };
}

describe('a failed turn retried as a fork', () => {
  it('runs the follow-ups on the fork and writes nothing to the root track', async () => {
    const { daemon, events, folder, metaStore, runs } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first', localId: 'l1' });
    const rootSession = metaStore.read(chatId)!.sessionId!;
    expect(rootSession).toBeTruthy();
    await daemon.intake
      .sendInput({ chatId, message: 'broken', localId: 'l2' })
      .catch(() => undefined);
    await vi.waitFor(() => expect(runs).toHaveLength(2));

    const failedAt = events.length;
    // The client retries the failed message as a fork of the root track.
    await daemon.branches.fork({
      chatId,
      seq: 0,
      message: 'broken',
      localId: 'fork-l2',
      forkPoint: { throughNativeId: 'native-1', fromSessionId: rootSession },
    });
    const meta = metaStore.read(chatId)!;
    const rootId = `${chatId}-b0`;
    const forkId = `${chatId}-b1`;
    expect(meta.activeBranchId).toBe(forkId);
    await vi.waitFor(() => expect(runs).toHaveLength(3));
    // The fork's first turn forks the root's session at the fork point.
    expect(runs[2]!.fork).toEqual({ throughNativeId: 'native-1', fromSessionId: rootSession });
    expect(runs[2]!.resume).toBe(rootSession);
    await vi.waitFor(() => expect(metaStore.read(chatId)!.status).not.toBe('running'));

    // A voice message arrives before anything else is typed: it lands on the fork's track.
    const prefix = '[voice hand-off • web] ';
    const early = daemon.voice.recordMessage({
      chatId,
      role: 'user',
      content: 'spoken early',
      owed: false,
    });
    expect(trackOf(daemon, chatId, early)).toBe(forkId);

    // The chat was left errored (as the refused sends in production did); the next turn that succeeds clears it.
    metaStore.update(chatId, (m) => ({
      ...m,
      status: 'errored',
      lastError: { code: 'history_write_failed', message: 'x', at: 1 },
    }));
    daemon.chatState.get(chatId)!.status = 'errored';
    // A typed follow-up, then a voice hand-off.
    await daemon.intake.sendInput({ chatId, message: 'second', localId: 'l3' });
    const seq = daemon.voice.recordMessage({
      chatId,
      role: 'user',
      content: `${prefix}third`,
      owed: false,
    });
    await daemon.intake.sendInput({
      chatId,
      message: 'third',
      localId: 'H1',
      voicePrefix: prefix,
      fromUser: true,
      deliverDrawn: seq,
    });
    await vi.waitFor(() => expect(runs).toHaveLength(5));
    expect(runs[4]!.prompt).toContain('third');

    const after = metaStore.read(chatId)!;
    expect(after.activeBranchId).toBe(forkId);
    const forkSession = after.branches!.find((b) => b.branchId === forkId)!.sessionId;
    expect(forkSession).toBeTruthy();
    // Follow-ups resumed the fork's session, not the root's.
    for (const r of runs.slice(3)) expect(r.resume).toBe(forkSession);
    // Nothing was written to the root after the fork.
    const rootLog = readBack(daemon, chatId, { branchId: rootId });
    const rootText = JSON.stringify(rootLog);
    expect(rootText).not.toContain('second');
    expect(rootText).not.toContain('third');
    expect(rootText).not.toContain('spoken early');
    // The chat's idea of where it writes is the fork, not a cached root.
    expect(
      (
        daemon as unknown as { chatEvents: { branchIdFor(c: string): string } }
      ).chatEvents.branchIdFor(chatId),
    ).toBe(forkId);
    // No refusal, and the chat is not left errored.
    expect(events.slice(failedAt).filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(after.status).toBe('active');
    expect(after.lastError).toBeUndefined();
  });
  it('writes messages that arrive while the fork is still on its first turn to the fork', async () => {
    let release!: () => void;
    const open = new Promise<void>((r) => (release = r));
    const { daemon, events, folder, metaStore, runs } = setup({ call: 3, open });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first', localId: 'l1' });
    const rootSession = metaStore.read(chatId)!.sessionId!;
    await daemon.intake
      .sendInput({ chatId, message: 'broken', localId: 'l2' })
      .catch(() => undefined);
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    const forked = daemon.branches.fork({
      chatId,
      seq: 0,
      message: 'broken',
      localId: 'fork-l2',
      forkPoint: { throughNativeId: 'native-1', fromSessionId: rootSession },
    });
    const rootId = `${chatId}-b0`;
    const forkId = `${chatId}-b1`;
    // The fork's first turn is running and has not finished when two more messages arrive.
    await vi.waitFor(() => expect(runs).toHaveLength(3));
    const sends = [
      daemon.intake.sendInput({ chatId, message: 'mid-a', localId: 'm1' }),
      daemon.intake.sendInput({ chatId, message: 'mid-b', localId: 'm2' }),
    ];
    // Both are taken while the fork's first turn is still held open.
    await vi.waitFor(() =>
      expect(
        events
          .filter((e) => e.type === 'chat.input_ack')
          .map((e) => (e as { localId?: string }).localId),
      ).toEqual(expect.arrayContaining(['m1', 'm2'])),
    );
    expect(runs).toHaveLength(3);
    release();
    await Promise.all([forked, ...sends]);
    await vi.waitFor(() => expect(runs.map((r) => r.prompt).join(' ')).toContain('mid-b'));
    await vi.waitFor(() => expect(metaStore.read(chatId)!.status).not.toBe('running'));

    const userSeqs = events
      .filter(
        (e) =>
          e.type === 'chat.message' &&
          (e as { role?: string }).role === 'user' &&
          ['mid-a', 'mid-b'].includes((e as { content?: string }).content ?? ''),
      )
      .map((e) => (e as { seq: number }).seq);
    expect(userSeqs).toHaveLength(2);
    for (const seq of userSeqs) expect(trackOf(daemon, chatId, seq)).toBe(forkId);
    const rootText = JSON.stringify(readBack(daemon, chatId, { branchId: rootId }));
    expect(rootText).not.toContain('mid-a');
    expect(rootText).not.toContain('mid-b');
    expect(metaStore.read(chatId)!.activeBranchId).toBe(forkId);
  });
});

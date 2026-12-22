// A goal's rows read the same live and after a reload (spec/04 § Goals): the record carries the
// trigger, so nothing about a goal turn is rebuilt by guessing at its text.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatDirOf } from '../src/meta.js';
import type { WireEvent } from '@patch/wire';
import { goalHarness, until, verdict } from './support/goalHarness.js';

const rows = (events: WireEvent[]) =>
  events.filter(
    (e): e is Extract<WireEvent, { seq: number }> & WireEvent =>
      e.type === 'chat.message' && (e.role === 'user' || e.line?.type === 'goal'),
  );

describe('a goal turn that is owed', () => {
  it('keeps its trigger on disk, so a re-send after a restart is still a goal turn', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { daemon, folder } = goalHarness(() => null, { backend: async () => void (await gate) });
    const chatId = await daemon.spawner.spawn({ folder });
    const sent = daemon.intake.sendInput({
      chatId,
      message: 'carry on',
      localId: 'L1',
      origin: 'machine',
      goalTrigger: { kind: 'continue', reason: 'build it' },
    });
    const owed = () =>
      (
        JSON.parse(
          readFileSync(join(chatDirOf(daemon.metaStore, chatId), 'session.json'), 'utf8'),
        ) as {
          entries: Array<{ localId: string; turn: { goalTrigger?: unknown } }>;
        }
      ).entries.find((e) => e.localId === 'L1');
    await until(
      () => existsSync(join(chatDirOf(daemon.metaStore, chatId), 'session.json')),
      'the turn to be owed',
    );
    expect(owed()?.turn.goalTrigger).toEqual({ kind: 'continue', reason: 'build it' });
    release();
    await sent;
  });
});

describe('goal rows, live and replayed', () => {
  it('are the same rows with the same triggers', async () => {
    let checks = 0;
    const { daemon, folder, events } = goalHarness(() =>
      ++checks === 1 ? verdict('not_complete', 'build it') : verdict('complete'),
    );
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.goals.setProse(chatId, 'ship it');
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await until(
      () => daemon.chatState.require(chatId).goalSet?.endedAt !== undefined,
      'the goal to be complete',
    );

    const live = rows(events.filter((e) => 'chatId' in e && e.chatId === chatId));
    const replayed = rows(daemon.readHistory({ chatId, fromSeq: 0, limit: 200 }).events);
    expect(live.some((e) => e.type === 'chat.message' && e.line?.type === 'goal')).toBe(true);
    const triggers = live.flatMap((e) =>
      e.type === 'chat.message' && e.goalTrigger ? [e.goalTrigger.kind] : [],
    );
    expect(triggers).toEqual(['continue']);
    // The trigger line carries its step, so a reload draws the same quiet turn.
    const steps = live.flatMap((e) =>
      e.type === 'chat.message' && e.line?.type === 'trigger' ? [e.line.step] : [],
    );
    expect(steps).toEqual(['continue']);
    const strip = (e: WireEvent) => {
      const {
        createdAt: _t,
        branchId: _b,
        nativeRef: _n,
        ...rest
      } = e as WireEvent & Record<'createdAt' | 'branchId' | 'nativeRef', unknown>;
      void [_t, _b, _n];
      return rest;
    };
    expect(replayed.map(strip)).toEqual(live.map(strip));
  });
});

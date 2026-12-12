// A direct call carries on through a host restart (spec/07 § A host restart): the
// restarted host restores the call as lost, and the device holding it, whose line
// never dropped, announces it again, so the call goes back to live and the call
// bar stops saying Reconnecting. The device side here is the shared controller
// web and the phone run (`@patch/wire/call-controller`), driving the same HTTP
// report a real device makes; the server and host are the real processes.
import { expect } from 'vitest';
import { CallController, type CallDriver } from '@patch/wire/call-controller';
import {
  EMPTY_CALL_SET,
  applyCallRecord,
  replaceCallSet,
  type CallRecord,
  type CallSet,
} from '@patch/wire/call-model';
import type { WireEvent } from '@patch/wire';
import { check, TODOIST } from './checklist.js';
import { until } from './harness.js';

check(
  'C1',
  'restart the host during a direct call: the call comes back live, not stuck reconnecting',
  TODOIST.hostRestart,
  async (c) => {
    const { st } = c;
    const { s, chat } = await c.newChat('s1');
    let set: CallSet = EMPTY_CALL_SET;
    let line: { callId: string } | null = null;
    const log: string[] = [];
    const states: string[] = [];
    const announce = async (r: { callId: string; chatId: string }): Promise<void> => {
      const res = await st.apiAs('s1', 'POST', '/api/voice/direct/start', {
        chatId: r.chatId,
        callId: r.callId,
      });
      expect(res.status, 'the device can report its line').toBe(200);
    };
    const driver: CallDriver = {
      line: () => line,
      dial: (record) => {
        line = { callId: record.callId };
        log.push(`dial:${record.state}`);
        void announce(record);
      },
      hangUp: () => {
        line = null;
        log.push('hangUp');
      },
      reannounce: () => {
        log.push('reannounce');
        const held = line === null ? undefined : set.calls[line.callId];
        if (held !== undefined) void announce(held);
      },
      follow: () => {
        log.push('follow');
      },
    };
    const controller = new CallController(driver, () => 's1');
    let seen = 0;
    /** Feed the controller every call frame the surface has been sent since last time. */
    const pump = (): void => {
      for (; seen < s.events.length; seen++) {
        const e = s.events[seen] as WireEvent & { record?: CallRecord; records?: CallRecord[] };
        if (e.type === 'call.record' && e.record) set = applyCallRecord(set, e.record);
        else if (e.type === 'call.set' && e.records) set = replaceCallSet(set, e.records);
        else continue;
        const mine = Object.values(set.calls).find((r) => r.chatId === chat);
        if (mine && states.at(-1) !== mine.state) states.push(mine.state);
        controller.update(set);
      }
    };
    const stateOf = (): string | undefined => {
      pump();
      return Object.values(set.calls).find((r) => r.chatId === chat)?.state;
    };

    s.raw({
      type: 'call.command',
      requestId: 'start-1',
      op: 'start',
      kind: 'direct',
      chatId: chat,
    } as WireEvent);
    await until('the direct call to go live', 30_000, () => stateOf() === 'live');

    await st.restartHostGraceful();
    await until('the call to come back live after the host restart', 30_000, () => {
      const now = stateOf();
      return states.includes('lost') && now === 'live';
    });
    c.note('call states seen by the device', states);
    c.note('device actions', log);
    expect(states).toContain('lost');
    expect(log).toContain('reannounce');
    expect(stateOf()).toBe('live');
  },
);

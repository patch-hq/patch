import { describe, expect, it } from 'vitest';
import { CallController, movedInPlace, type CallDriver } from '../src/call-controller.js';
import {
  EMPTY_CALL_SET,
  applyCallRecord,
  replaceCallSet,
  type CallRecord,
  type CallSet,
} from '../src/call-model.js';

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'c1',
  kind: 'agent',
  chatId: 'chat',
  state: 'connecting',
  surfaceId: 'me',
  surfaceKind: 'web',
  sessionId: null,
  startedAt: 1,
  rev: 1,
  ...over,
});

/** A surface's audio: it has a line from the moment it is told to dial, as a real one does. */
class FakeDriver implements CallDriver {
  lineOn: string | null = null;
  chatOn: string | undefined;
  log: string[] = [];
  line() {
    return this.lineOn === null
      ? null
      : { callId: this.lineOn, ...(this.chatOn !== undefined ? { chatId: this.chatOn } : {}) };
  }
  dial(r: CallRecord) {
    this.lineOn = r.callId;
    if (r.kind === 'direct') this.chatOn = r.chatId;
    this.log.push(`dial ${r.callId}:${r.state}`);
  }
  follow(r: CallRecord) {
    this.chatOn = r.chatId;
    this.log.push(`follow ${r.chatId}`);
  }
  hangUp() {
    this.lineOn = null;
    this.log.push('hangUp');
  }
  reannounce() {
    this.log.push('reannounce');
  }
}

function surface(id: string) {
  const driver = new FakeDriver();
  const controller = new CallController(driver, () => id);
  let set: CallSet = EMPTY_CALL_SET;
  return {
    driver,
    record: (r: CallRecord) => controller.update((set = applyCallRecord(set, r))),
    replace: (rs: CallRecord[]) => controller.update((set = replaceCallSet(set, rs))),
  };
}

describe('the surface controller', () => {
  it('a direct call the host marked lost while this surface kept its line is announced again', () => {
    const s = surface('me');
    s.record(record({ kind: 'direct', state: 'live' }));
    // The host restarted: it restores the call as lost, though the line here never dropped.
    s.record(record({ kind: 'direct', state: 'lost', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'reannounce']);
    // Announced, the host marks it live again, and nothing more is sent.
    s.record(record({ kind: 'direct', state: 'live', rev: 3 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'reannounce']);
  });

  it('a direct call switched to another chat is followed there by the line, not hung up', () => {
    const s = surface('me');
    s.record(record({ kind: 'direct', state: 'live' }));
    s.record(record({ kind: 'direct', state: 'live', chatId: 'other', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'follow other']);
    // Told again, it is already there.
    s.record(record({ kind: 'direct', state: 'live', chatId: 'other', rev: 3 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'follow other']);
  });

  it('an agent call switched to another chat is left to its session, which moved on the host', () => {
    const s = surface('me');
    s.record(record({ state: 'live' }));
    s.record(record({ state: 'live', chatId: 'other', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:live']);
  });

  it("an agent call marked lost is left to its own line's redial", () => {
    const s = surface('me');
    s.record(record({ state: 'live' }));
    s.record(record({ state: 'lost', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:live']);
  });

  it('dials a call this surface holds that has no line yet, once however often it is told', () => {
    const s = surface('me');
    s.record(record());
    s.record(record({ rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:connecting']);
  });

  it('leaves a call held by someone else alone', () => {
    const s = surface('me');
    s.record(record({ surfaceId: 'other' }));
    expect(s.driver.log).toEqual([]);
  });

  it('moving the call away hangs up quietly; moving it here dials', () => {
    const phone = surface('phone');
    const web = surface('web');
    const held = record({ surfaceId: 'phone', state: 'live', sessionId: 's1' });
    phone.record(held);
    web.record(held);
    expect(phone.driver.log).toEqual(['dial c1:live']);
    const moved = record({ surfaceId: 'web', rev: 2, state: 'connecting', sessionId: null });
    phone.record(moved);
    web.record(moved);
    expect(phone.driver.log).toEqual(['dial c1:live', 'hangUp']);
    expect(web.driver.log).toEqual(['dial c1:connecting']);
  });

  it('after a reconnect, a call held here with no line (the page was reloaded, the app was killed) is redialled', () => {
    const s = surface('me');
    s.replace([record({ state: 'live', sessionId: 's1' })]);
    expect(s.driver.log).toEqual(['dial c1:live']);
  });

  it('after a host restart the call comes back lost and is dialled again on the same call', () => {
    const s = surface('me');
    s.record(record({ state: 'live', rev: 3 }));
    s.driver.lineOn = null;
    s.record(record({ state: 'lost', rev: 4, lostAt: 9 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'dial c1:lost']);
  });

  it('does not dial over a line that is already redialling by itself', () => {
    const s = surface('me');
    s.record(record({ state: 'live' }));
    s.record(record({ state: 'lost', rev: 2, lostAt: 9 }));
    expect(s.driver.log).toEqual(['dial c1:live']);
  });

  it('an end arriving while the line is still dialling stops it', () => {
    const s = surface('me');
    s.record(record());
    s.record(record({ state: 'ended', rev: 2, endReason: 'ended_by_user' }));
    expect(s.driver.log).toEqual(['dial c1:connecting', 'hangUp']);
    s.record(record({ rev: 1 }));
    expect(s.driver.log).toHaveLength(2);
  });

  it('a call missing from a fresh set (its end was missed while away) stops the line', () => {
    const s = surface('me');
    s.record(record({ state: 'live' }));
    s.replace([]);
    expect(s.driver.log).toEqual(['dial c1:live', 'hangUp']);
  });

  it('a paused call has no line, and resuming dials it', () => {
    const s = surface('me');
    s.record(record({ state: 'live' }));
    s.record(record({ state: 'paused', pauseReason: 'button', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'hangUp']);
    s.record(record({ state: 'connecting', rev: 3 }));
    expect(s.driver.log).toEqual(['dial c1:live', 'hangUp', 'dial c1:connecting']);
  });

  it("a ringing call is nobody's line until it is accepted", () => {
    const s = surface('me');
    s.record(record({ state: 'ringing', surfaceId: null, surfaceKind: null }));
    expect(s.driver.log).toEqual([]);
    s.record(record({ state: 'connecting', rev: 2 }));
    expect(s.driver.log).toEqual(['dial c1:connecting']);
  });
});

describe('a voice agent call that changes chat with its line up', () => {
  const live = record({ state: 'live', sessionId: 's1' });
  const set = (r: CallRecord): CallSet => applyCallRecord(EMPTY_CALL_SET, r);
  const moved = (over: Partial<CallRecord>, me: string | null = 'me') =>
    movedInPlace(set(live), set({ ...live, chatId: 'other', rev: 2, ...over }), me);

  it('is said by a sound of its own, as nothing redials', () => {
    expect(moved({})).toBe(true);
  });

  it('is not when the line redials, when it has not moved, or when another surface holds it', () => {
    expect(moved({ state: 'connecting', sessionId: null })).toBe(false);
    expect(moved({ chatId: 'chat' })).toBe(false);
    expect(moved({}, 'someone-else')).toBe(false);
    expect(moved({}, null)).toBe(false);
  });

  it('is not for a direct call, whose line plays its own as it follows', () => {
    const direct = { ...live, kind: 'direct' as const };
    expect(movedInPlace(set(direct), set({ ...direct, chatId: 'other', rev: 2 }), 'me')).toBe(
      false,
    );
  });
});

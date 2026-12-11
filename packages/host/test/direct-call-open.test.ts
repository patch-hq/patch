// spec/07 § Direct calls — whether a direct call is open on a chat, so its device
// reads the chat's replies (the call note, and spec/09 § Said in a call). The
// call's record answers it, so a host restart mid-call does not forget the call.

import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { CallRecord, CallState } from '@patch/wire';
import { createVoiceFrames } from '../src/link/voiceFrames.js';
import type { VoiceFramesDeps } from '../src/link/voiceFrames.js';

function frames(records: Array<Pick<CallRecord, 'kind' | 'chatId' | 'state'>>) {
  return createVoiceFrames({
    hostId: 'h1',
    logger: pino({ level: 'silent' }),
    voice: { speakerId: undefined, recentVoices: undefined },
    chatVoice: { directCallStarted: () => undefined, directCallEnded: () => undefined },
    calls: { snapshot: () => records as CallRecord[] },
  } as unknown as VoiceFramesDeps);
}

const direct = (state: CallState, chatId = 'c1') => ({ kind: 'direct' as const, chatId, state });

describe('a direct call open on a chat', () => {
  it('is one whose record is connecting, live, or lost (a restart marks it lost)', () => {
    for (const state of ['connecting', 'live', 'lost'] as const) {
      expect(frames([direct(state)]).onDirectCall('c1')).toBe(true);
    }
  });

  it('is not a paused or ended call, an agent call, or a call on another chat', () => {
    expect(frames([direct('paused')]).onDirectCall('c1')).toBe(false);
    expect(frames([direct('ended')]).onDirectCall('c1')).toBe(false);
    expect(frames([{ kind: 'agent', chatId: 'c1', state: 'live' }]).onDirectCall('c1')).toBe(false);
    expect(frames([direct('live', 'c2')]).onDirectCall('c1')).toBe(false);
  });

  it('an older build that reports its call with no record still counts', () => {
    const f = frames([]);
    f.frames.open['patch.voice.direct_call_start']!(
      { type: 'patch.voice.direct_call_start', chatId: 'c1' } as never,
      () => undefined,
    );
    expect(f.onDirectCall('c1')).toBe(true);
  });
});

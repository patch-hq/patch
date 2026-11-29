// What a surface keeps about a spoken alert (spec/07 § Call logs).

import { describe, expect, test } from 'vitest';
import { AnnouncementLog, decodeAudio, encodeAudio } from '../src/audio.js';

describe('AnnouncementLog', () => {
  test('steps are stamped with the session and the call when flushed, and survive the codec', () => {
    let t = 100;
    const log = new AnnouncementLog('call-1', () => t++);
    log.mark('speak_received');
    log.mark('open');
    log.mark('first_audio');
    log.mark('first_audio');
    log.mark('playback_start');
    log.mark('playback_end');
    log.mark('closed', 'spoken');
    const frame = log.frame('sess-1')!;
    expect(frame.entries.map((e) => (e.kind === 'announcement' ? e.step : e.kind))).toEqual([
      'speak_received',
      'open',
      'first_audio',
      'playback_start',
      'playback_end',
      'closed',
    ]);
    expect(frame.entries.at(-1)).toMatchObject({
      sessionId: 'sess-1',
      callId: 'call-1',
      detail: 'spoken',
    });
    expect(decodeAudio(encodeAudio(frame))).toEqual(frame);
  });

  test('says nothing when nothing happened, and a closing reason is kept every time', () => {
    const log = new AnnouncementLog('c');
    expect(log.frame('s')).toBeNull();
    log.mark('closed', 'host closed the socket');
    expect(log.has('closed')).toBe(true);
    expect(log.summary()).toContain('closed(host closed the socket)');
  });
});

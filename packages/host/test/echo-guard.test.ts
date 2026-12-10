import { describe, test, expect } from 'vitest';
import { EchoGuard, ECHO_WINDOW_MS } from '../src/audio/echo-guard.js';

describe('EchoGuard', () => {
  test('a transcript that repeats what the agent just said is an echo', () => {
    const g = new EchoGuard();
    g.noteSpoken('Sure thing. I can hear you fine, go ahead.', 1000);
    expect(g.isEcho('I can hear you fine', 2000)).toBe(true);
  });

  test('STT dropping or changing a word still matches', () => {
    const g = new EchoGuard();
    g.noteSpoken('I can hear you fine', 0);
    expect(g.isEcho('I can hear you find', 1000)).toBe(true);
    expect(g.isEcho('can hear you fine', 1000)).toBe(true);
  });

  test('something the user actually said is not an echo', () => {
    const g = new EchoGuard();
    g.noteSpoken('I can hear you fine', 0);
    expect(g.isEcho('please open the garage door', 1000)).toBe(false);
  });

  test('words scattered across a long reply do not make a match', () => {
    const g = new EchoGuard();
    g.noteSpoken(
      'I can open the file and then you should check that it can run before we hear anything about the fine details of this.',
      0,
    );
    expect(g.isEcho('I can hear you fine', 1000)).toBe(false);
  });

  test('a short answer is never an echo, even when the agent just said it', () => {
    const g = new EchoGuard();
    g.noteSpoken('Yes', 0);
    expect(g.isEcho('yes', 100)).toBe(false);
    expect(g.isEcho('yes please', 100)).toBe(false);
  });

  test('an old sentence no longer counts', () => {
    const g = new EchoGuard();
    g.noteSpoken('I can hear you fine', 0);
    expect(g.isEcho('I can hear you fine', ECHO_WINDOW_MS + 1)).toBe(false);
  });

  test('nothing spoken, nothing to echo', () => {
    expect(new EchoGuard().isEcho('I can hear you fine', 0)).toBe(false);
  });
});

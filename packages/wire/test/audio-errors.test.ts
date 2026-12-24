import { describe, expect, test, vi } from 'vitest';
import { LIVE_WORDS_STOPPED } from '../src/chat-status-label.js';
import {
  allVoiceErrorRows,
  AudioErrorCode,
  failureText,
  liveWordsNotice,
  onCallOf,
  voiceFailureOf,
  voiceToast,
  VoiceFailureError,
} from '../src/audio-errors.js';

const MAX_SENTENCE = 70;
const JARGON = /\b(token|secret|wss|session|signature|jti|frame|sdk|mcp|stt|tts)\b/i;

describe('the voice error table', () => {
  const rows = allVoiceErrorRows();

  test('has a row for every code', () => {
    expect(rows.map((r) => r.code)).toEqual([...AudioErrorCode.options]);
  });

  test.each(rows.filter((r) => r.sentence !== ''))('$code: one short plain sentence', (r) => {
    expect(r.sentence).toMatch(/[.]$/);
    expect(r.sentence.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(r.sentence).not.toMatch(JARGON);
  });

  test.each(rows)('$code: a title without jargon', (r) => {
    expect(r.title).not.toMatch(JARGON);
  });
});

describe('voiceToast', () => {
  const none = {};

  test('says the table sentence, never the host message', () => {
    const t = voiceToast({ code: 'auth_failed', message: 'voice token: signature mismatch' }, none);
    expect(t.title.text).toBe('Voice couldn’t start');
    expect(t.detail).toBe('Try again. If it keeps happening, report it.');
    expect(t.detail).not.toContain('signature');
  });

  test('a code from a newer host is a generic failure with Report a problem', () => {
    const report = vi.fn();
    const t = voiceToast(
      { code: 'brand_new' as never, message: 'x' },
      { 'report-problem': report },
    );
    expect(t.title.text).toBe('Voice failed');
    expect(t.action?.label).toBe('Report a problem');
    t.action?.run();
    expect(report).toHaveBeenCalled();
  });

  test('a row marked as the host’s sentence shows the host’s message', () => {
    const t = voiceToast(
      { code: 'voice_key_missing', message: 'Add a Gemini key in Settings.' },
      none,
    );
    expect(t.detail).toBe('Add a Gemini key in Settings.');
  });

  test('names the host when the surface knows it, and falls back to your computer', () => {
    const failure = { code: 'host_unreachable', message: 'gone' } as const;
    expect(voiceToast(failure, none, 'Work mac').detail).toBe(
      'Work mac is offline. The call picks up when it’s back.',
    );
    expect(voiceToast(failure, none).detail).toBe(
      'Your computer is offline. The call picks up when it’s back.',
    );
  });

  test('a step the surface cannot do is not offered', () => {
    const failure = { code: 'token_expired', message: 'expired' } as const;
    expect(voiceToast(failure, none).retry).toBeUndefined();
    const retry = vi.fn();
    expect(voiceToast(failure, { retry }).retry).toBe(retry);
  });
});

describe('what a call does on a code', () => {
  test.each([
    ['voice_tool_failed', 'continues'],
    ['mic_silent', 'continues'],
    ['host_unreachable', 'resumes'],
    ['voice_cost_limit', 'ends'],
    ['brand_new', 'ends'],
  ])('%s → %s', (code, expected) => {
    expect(onCallOf(code as never)).toBe(expected);
  });
});

describe('a failure that travels as an error', () => {
  test('keeps its code, and its message is the raw line for logs', () => {
    const failure = { code: 'sdk_error', message: 'turn failed' } as const;
    const e = new VoiceFailureError(failure);
    expect(voiceFailureOf(e)).toEqual(failure);
    expect(e.message).toBe('sdk_error: turn failed');
    expect(failureText(failure)).toBe('sdk_error: turn failed');
    expect(voiceFailureOf(new Error('x'))).toBeNull();
  });
});

describe('what is said when the live words of a dictation stop', () => {
  test('says "stopped" for a stream that could not vouch for the audio, or no host answer at all', () => {
    expect(liveWordsNotice(undefined)).toBe(LIVE_WORDS_STOPPED);
    expect(liveWordsNotice({ code: 'deepgram_unavailable', message: 'x' })).toBe(
      LIVE_WORDS_STOPPED,
    );
  });

  test("gives the host's own reason when its setup refused the session, once", () => {
    const said = liveWordsNotice({
      code: 'whisper_unavailable',
      message: 'this host has no streaming speech model. Switch Dictation to another engine.',
    });
    expect(said).toBe(
      'Live words off: this host has no streaming speech model. Switch Dictation to another engine. All of it is kept and read when you stop.',
    );
  });
});

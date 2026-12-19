import { describe, it, expect } from 'vitest';
import {
  callActivity,
  callBarView,
  callDetailRows,
  callStatusWord,
  costWarningText,
  switchedSpeech,
} from '../src/call-bar.js';

const live = {
  connecting: false,
  reconnecting: false,
  paused: false,
  activity: 'listening',
  muted: false,
  onCallChat: false,
} as const;

describe('callBarView', () => {
  it('a line that is up listens, speaks or works, tinted live', () => {
    expect(callBarView(live)).toEqual({ statusIcon: 'listening', tint: 'live', word: null });
    expect(callBarView({ ...live, activity: 'speaking' }).statusIcon).toBe('speaking');
    expect(callBarView({ ...live, activity: 'working' }).statusIcon).toBe('working');
  });

  it('the agent icon is hidden on the call’s own chat, but speaking is not', () => {
    const here = { ...live, onCallChat: true };
    expect(callBarView({ ...here, activity: 'working' }).statusIcon).toBe('idle');
    expect(callBarView({ ...here, activity: 'speaking' }).statusIcon).toBe('speaking');
  });

  it('a muted or connecting line is still', () => {
    expect(callBarView({ ...live, muted: true }).statusIcon).toBe('idle');
    expect(callBarView({ ...live, connecting: true }).statusIcon).toBe('idle');
  });

  it('paused, reconnecting and failed each take their own icon, tint and word', () => {
    expect(callBarView({ ...live, paused: true })).toEqual({
      statusIcon: 'paused',
      tint: 'paused',
      word: null,
    });
    expect(callBarView({ ...live, reconnecting: true, activity: 'speaking' })).toEqual({
      statusIcon: 'reconnecting',
      tint: 'reconnecting',
      word: 'Reconnecting…',
    });
    expect(callBarView({ ...live, reconnecting: true, failed: true })).toEqual({
      statusIcon: 'lost',
      tint: 'lost',
      word: 'Connection lost',
    });
  });
});

describe('callActivity', () => {
  it('reads an agent call from its phase', () => {
    expect(callActivity({ phase: 'thinking', direct: null })).toBe('working');
    expect(callActivity({ phase: 'speaking', direct: null })).toBe('speaking');
    expect(callActivity({ phase: 'listening', speaking: true, direct: null })).toBe('speaking');
    expect(callActivity({ phase: 'transcribing', direct: null })).toBe('listening');
  });

  it('reads a direct call from its own line', () => {
    expect(callActivity({ phase: 'listening', direct: { line: 'sending' } })).toBe('working');
    expect(callActivity({ phase: 'listening', direct: { line: 'working' } })).toBe('working');
    expect(callActivity({ phase: 'listening', direct: { line: 'speaking' } })).toBe('speaking');
    expect(callActivity({ phase: 'thinking', direct: { line: 'hearing' } })).toBe('listening');
  });
});

describe('callDetailRows', () => {
  it('names the engines only for a direct call, and the cost only once known', () => {
    expect(callDetailRows({ mode: 'call', engines: null, cost: null })).toEqual([['Mode', 'Call']]);
    expect(
      callDetailRows({
        mode: 'call',
        engines: { hearing: 'Groq Whisper', voice: 'Kokoro' },
        cost: { usd: 0.0031, estimate: true },
      }),
    ).toEqual([
      ['Hearing', 'Groq Whisper'],
      ['Voice', 'Kokoro'],
      ['Mode', 'Direct call'],
      ['Cost', '≈ $0.0031'],
    ]);
    expect(callDetailRows({ mode: 'hands-free', engines: null, cost: null })[0]).toEqual([
      'Mode',
      'Hands-free',
    ]);
  });
});

describe('costWarningText', () => {
  it('words the spend, and when the call ends by itself', () => {
    expect(costWarningText({ usd: 1.02, passedUsd: 1 })).toBe('This call has passed $1.00.');
    expect(costWarningText({ usd: 1.9, endsAtUsd: 2 })).toBe(
      'This call has cost $1.90. The call ends by itself at $2.00.',
    );
  });
});

describe('callStatusWord', () => {
  it('says what the line is doing, whichever chat is on screen', () => {
    expect(callStatusWord(live)).toBe('Listening');
    expect(callStatusWord({ ...live, activity: 'working' })).toBe('Thinking…');
    expect(callStatusWord({ ...live, activity: 'working', onCallChat: true })).toBe('Thinking…');
    expect(callStatusWord({ ...live, activity: 'speaking' })).toBe('Speaking');
    expect(callStatusWord({ ...live, muted: true })).toBe('Muted');
    expect(callStatusWord({ ...live, connecting: true })).toBe('Connecting…');
  });

  it('a line that is not up outranks what it was doing', () => {
    expect(callStatusWord({ ...live, paused: true, muted: true })).toBe('Paused');
    expect(callStatusWord({ ...live, reconnecting: true, activity: 'speaking' })).toBe(
      'Reconnecting…',
    );
    expect(callStatusWord({ ...live, failed: true, reconnecting: true })).toBe('Connection lost');
  });
});

describe('switchedSpeech', () => {
  it('says the chat title with anything unspeakable taken out', () => {
    expect(switchedSpeech('Garden')).toBe('Switched to Garden');
    expect(switchedSpeech('🌱 **Garden** plans_v2 [draft]')).toBe(
      'Switched to Garden plans v2 draft',
    );
    expect(switchedSpeech("Tom's kitchen, 2nd pass")).toBe("Switched to Tom's kitchen, 2nd pass");
  });
  it('a title with nothing speakable is just Switched', () => {
    expect(switchedSpeech('🌱🌱 ***')).toBe('Switched');
  });
});

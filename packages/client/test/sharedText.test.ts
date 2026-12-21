import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ROW_SETTLE_MS,
  matchLevelOf,
  numberAt,
  reachLine,
  sinceLabel,
  sliderText,
  useSettled,
  useTtsVoices,
  useVoiceCatalog,
  usePresenceStore,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('sinceLabel', () => {
  it('is the time today, and the date and time before that', () => {
    const at = new Date(2026, 4, 3, 14, 5).getTime();
    const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(sinceLabel(at, new Date(2026, 4, 3, 20).getTime())).toBe(time);
    expect(sinceLabel(at, new Date(2026, 4, 5, 20).getTime())).toContain(time);
    expect(sinceLabel(at, new Date(2026, 4, 5, 20).getTime())).not.toBe(time);
  });
});

describe('settings text', () => {
  it('numberAt reads a dotted path and nothing else', () => {
    expect(numberAt({ a: { b: 3 } }, 'a.b')).toBe(3);
    expect(numberAt({ a: { b: '3' } }, 'a.b')).toBeUndefined();
    expect(numberAt({ a: null }, 'a.b')).toBeUndefined();
    expect(numberAt(undefined, 'a')).toBeUndefined();
  });

  it('reachLine says only what limits the host', () => {
    expect(reachLine({ reach: 'none' } as never)).toBe('No screen available');
    expect(reachLine({ reach: 'controls' } as never)).toBe(
      'App controls only. Screenshots need a display.',
    );
    expect(
      reachLine({ reach: 'controls', blocked: { permission: 'screen-recording' } } as never),
    ).toBeUndefined();
    expect(reachLine({ reach: 'full' } as never)).toBeUndefined();
  });

  it('sliderText shows the minimum label, else the rounded value with its suffix', () => {
    const c = { min: 0, minLabel: 'Off', suffix: '×' } as never;
    expect(sliderText(c, 0)).toBe('Off');
    expect(sliderText(c, 0.954)).toBe('0.95×');
    expect(sliderText({ min: 0 } as never, 2)).toBe('2');
  });

  it('matchLevelOf is the nearest of the three levels', () => {
    expect(matchLevelOf(0)).toBe('relaxed');
    expect(matchLevelOf(10)).toBe('strict');
  });
});

describe('presence hooks', () => {
  const read = <T>(hook: () => T): T => {
    let out!: T;
    const Probe = (): null => {
      out = hook();
      return null;
    };
    act(() => void create(createElement(Probe)));
    return out;
  };
  const hostState = (host: unknown): void => {
    act(() => {
      usePresenceStore.setState({ hosts: { h1: { hostId: 'h1', online: true, host } } as never });
    });
  };

  it('useTtsVoices is the first list any host reports for the engine', () => {
    hostState({ hostName: 'Box', ttsVoices: { kokoro: { voices: [] } } });
    expect(read(() => useTtsVoices('kokoro'))).toEqual({ voices: [] });
    expect(read(() => useTtsVoices('elevenlabs'))).toBeUndefined();
  });

  it('useVoiceCatalog reads the catalogs the hosts report', () => {
    hostState({ hostName: 'Box', voiceCatalog: {} });
    expect(read(() => useVoiceCatalog('openai')).state).not.toBe('ready');
    act(() =>
      usePresenceStore.setState({ hosts: { h1: { hostId: 'h1', online: true } } as never }),
    );
    expect(read(() => useVoiceCatalog('openai')).state).not.toBe('ready');
  });
});

describe('useSettled', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('holds the old value until the target has been quiet, landing on the latest', () => {
    let shown = '';
    const Probe = ({ value }: { value: string }): null => {
      shown = useSettled(value, ROW_SETTLE_MS);
      return null;
    };
    let r!: ReturnType<typeof create>;
    act(() => void (r = create(createElement(Probe, { value: 'a' }))));
    act(() => r.update(createElement(Probe, { value: 'b' })));
    expect(shown).toBe('a');
    act(() => void vi.advanceTimersByTime(100));
    act(() => r.update(createElement(Probe, { value: 'c' })));
    act(() => void vi.advanceTimersByTime(ROW_SETTLE_MS - 1));
    expect(shown).toBe('a');
    act(() => void vi.advanceTimersByTime(1));
    expect(shown).toBe('c');
  });
});

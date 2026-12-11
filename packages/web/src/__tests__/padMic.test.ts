import { describe, it, expect } from 'vitest';
import { activePadMic, registerPadMic, type PadMic } from '../lib/padMic.js';

const mic = (focus: boolean): PadMic => ({ hasFocus: () => focus, toggle: async () => 'started' });

describe('padMic', () => {
  it('picks only the Pad holding focus; an open but unfocused Pad never takes the chord', () => {
    expect(activePadMic()).toBeNull();
    const a = mic(false);
    const offA = registerPadMic('a', a);
    expect(activePadMic()).toBeNull();
    const b = mic(true);
    const offB = registerPadMic('b', b);
    expect(activePadMic()).toBe(b);
    offB();
    const c = mic(false);
    const offC = registerPadMic('c', c);
    expect(activePadMic()).toBeNull();
    offA();
    offC();
  });
});

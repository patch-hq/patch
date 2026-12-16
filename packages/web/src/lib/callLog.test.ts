import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLevelLog, logCallDetail, setCallDetail } from './callLog';

afterEach(() => {
  setCallDetail(false);
  vi.restoreAllMocks();
});

describe('call detail log', () => {
  it('writes nothing while developer logging is off', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    logCallDetail('mic level');
    expect(info).not.toHaveBeenCalled();
  });

  it('writes a line once developer logging is on', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    setCallDetail(true);
    logCallDetail('mic level');
    expect(info).toHaveBeenCalledWith('[patch-voice] mic level');
  });

  it('logs rms and peak once a second, not every frame', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    setCallDetail(true);
    let t = 0;
    const level = createLevelLog('mic', 1000, () => t);
    level(0.01);
    t = 500;
    level(0.04);
    expect(info).not.toHaveBeenCalled();
    t = 1000;
    level(0.01);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toBe('[patch-voice] mic level rms=0.1414 peak=0.2000');
  });
});

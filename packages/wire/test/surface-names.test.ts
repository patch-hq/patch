import { describe, expect, it } from 'vitest';
import { surfaceKindName, theSurface } from '../src/call-model.js';

describe('surface names', () => {
  it('names each kind of device the way a person does', () => {
    expect(theSurface('mobile')).toBe('the phone');
    expect(theSurface('desktop')).toBe('the desktop app');
    expect(theSurface('web')).toBe('the browser');
    expect(theSurface('voice-app')).toBe('Patch Voice');
    expect(surfaceKindName('desktop')).toBe('desktop app');
  });

  it('does not invent a name for a kind it does not know', () => {
    expect(surfaceKindName('tv')).toBeNull();
    expect(theSurface('tv')).toBe('another device');
    expect(theSurface(null)).toBe('another device');
  });
});

import { describe, expect, it } from 'vitest';
import { deviceLabel } from '../lib/deviceLabel.js';

describe('deviceLabel', () => {
  it('flags a headless browser', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36';
    expect(deviceLabel(ua)).toBe('Headless Chrome on Mac');
  });
  it('names a normal Chrome', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(deviceLabel(ua)).toBe('Chrome on Mac');
  });
  it('names the desktop app, whose user agent also says Chrome', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) patch/1.0.0 Chrome/131.0.0.0 Electron/33.0.0 Safari/537.36';
    expect(deviceLabel(ua)).toBe('the Patch app on Mac');
  });
});

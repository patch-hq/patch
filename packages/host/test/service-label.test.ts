import { describe, expect, it } from 'vitest';
import { SERVICE_LABEL, launchdPlist, launchdPlistPath } from '../src/installer/service/index.js';

describe('launchd service label', () => {
  it('is a product id, not a personal one', () => {
    expect(SERVICE_LABEL).toBe('io.github.patch-hq.host');
    expect(SERVICE_LABEL).not.toMatch(/tomchambers/);
  });

  it('is what the plist and its path carry', () => {
    const def = { nodePath: '/n', programPath: '/p', env: {}, home: '/h', uid: 1 };
    expect(launchdPlist(def)).toContain(`<key>Label</key><string>${SERVICE_LABEL}</string>`);
    expect(launchdPlistPath('/h')).toBe(`/h/Library/LaunchAgents/${SERVICE_LABEL}.plist`);
  });
});

// Live update (spec/14 § Live updates): the server reports its served bundle
// hash on auth.ok. A mismatch against the running bundle no longer reloads on
// the spot — it stages the update (webUpdateStore) for WebUpdateBanner to ask
// about, same as the desktop shell's own banner. Reloading only ever happens
// through `reloadNow`, wired to that banner's button.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { onServerVersion, reloadNow, __resetLiveUpdateForTests } from '../lib/liveUpdate.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

function seedRunningBundle(hash: string): void {
  const named = document.createElement('meta');
  named.name = 'patch-bundle';
  named.content = `assets/index-${hash}.js`;
  document.head.appendChild(named);
}

beforeEach(() => {
  document.head.querySelector('meta[name="patch-bundle"]')?.remove();
  delete (window as unknown as { patch?: unknown }).patch;
  __resetLiveUpdateForTests();
});

describe('onServerVersion', () => {
  it('stages the update when the server reports a different bundle than the running one', () => {
    seedRunningBundle('AAAA');
    onServerVersion('assets/index-BBBB.js');
    expect(useWebUpdateStore.getState().bundle).toBe('assets/index-BBBB.js');
    expect(useWebUpdateStore.getState().staleSince).not.toBeNull();
  });

  it('does NOT stage anything when the reported bundle matches the running one', () => {
    seedRunningBundle('AAAA');
    onServerVersion('assets/index-AAAA.js');
    expect(useWebUpdateStore.getState().bundle).toBeNull();
  });

  it("in the desktop app it asks the shell to fetch the server's screens and stages nothing itself", () => {
    const checkForUpdateNow = vi.fn();
    (window as unknown as { patch: unknown }).patch = {
      updateWebBundle: vi.fn(),
      checkForUpdateNow,
    };
    seedRunningBundle('AAAA');
    onServerVersion('assets/index-BBBB.js');
    expect(checkForUpdateNow).toHaveBeenCalledTimes(1);
    expect(useWebUpdateStore.getState().bundle).toBeNull();
  });

  it('is inert when there is no hashed running bundle (dev harness)', () => {
    onServerVersion('assets/index-BBBB.js');
    expect(useWebUpdateStore.getState().bundle).toBeNull();
  });

  it('ignores an absent webBundleHash (server serves no SPA)', () => {
    seedRunningBundle('AAAA');
    onServerVersion(undefined);
    expect(useWebUpdateStore.getState().bundle).toBeNull();
  });

  it('never reloads on its own — only reloadNow does', () => {
    seedRunningBundle('AAAA');
    onServerVersion('assets/index-BBBB.js');
    onServerVersion('assets/index-CCCC.js');
    // Two deploys landing back to back stage the latest bundle, but nothing
    // has called reload.
    expect(useWebUpdateStore.getState().bundle).toBe('assets/index-CCCC.js');
  });

  // The FIRST sighting is what ages, not the latest — a second deploy landing
  // before the user reloads must not reset the escalation clock.
  it('a repeat report keeps the original staleSince', () => {
    seedRunningBundle('AAAA');
    onServerVersion('assets/index-BBBB.js');
    const firstSeen = useWebUpdateStore.getState().staleSince;
    onServerVersion('assets/index-CCCC.js');
    expect(useWebUpdateStore.getState().staleSince).toBe(firstSeen);
  });
});

describe('reloadNow', () => {
  it('calls the reload seam (default window.location.reload)', () => {
    const reload = vi.fn();
    reloadNow({ reload });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

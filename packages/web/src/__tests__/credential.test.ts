// decodeSurfaceClaims — reads the surface identity from the stored credential
// JWT (the authenticated identity), used by the audio session instead of the
// optional `me.surface` field. G4 regression coverage.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  decodeSurfaceClaims,
  saveCredential,
  clearCredential,
  loadCredential,
  isWellFormedCredential,
  maybeAcceptDevCredential,
  onCredentialChange,
  takeHandedCredential,
} from '../lib/credential.js';
import { devicePublicKey, signWithDeviceKey } from '../lib/deviceKey.js';

function b64url(o: unknown): string {
  return btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function jwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'EdDSA' })}.${b64url(payload)}.sig`;
}

describe('decodeSurfaceClaims', () => {
  beforeEach(() => clearCredential());

  it('returns null when no credential is stored', () => {
    expect(decodeSurfaceClaims()).toBeNull();
  });

  it('reads surface_id + surface_kind from the credential JWT', () => {
    saveCredential(jwt({ surface_id: 'web-7', surface_kind: 'web', sub: 'acc' }));
    expect(decodeSurfaceClaims()).toEqual({ surfaceId: 'web-7', surfaceKind: 'web' });
  });

  it('defaults surface_kind to "web" when the claim is absent', () => {
    saveCredential(jwt({ surface_id: 'web-7' }));
    expect(decodeSurfaceClaims()).toEqual({ surfaceId: 'web-7', surfaceKind: 'web' });
  });

  it('returns null for a malformed (non-3-part) token', () => {
    saveCredential('not-a-jwt');
    expect(decodeSurfaceClaims()).toBeNull();
  });

  it('returns null when the payload has no surface_id', () => {
    saveCredential(jwt({ sub: 'acc' }));
    expect(decodeSurfaceClaims()).toBeNull();
  });

  it('returns null when the payload segment is not valid base64/JSON', () => {
    // Well-formed enough to pass isWellFormedCredential's shape check is not
    // required here — saveCredential stores raw, decodeSurfaceClaims parses
    // independently and must survive a throw from atob/JSON.parse.
    saveCredential('a.!!!notbase64!!!.c');
    expect(decodeSurfaceClaims()).toBeNull();
  });
});

describe('isWellFormedCredential', () => {
  it('rejects a token with the wrong number of parts', () => {
    expect(isWellFormedCredential('only.two')).toBe(false);
    expect(isWellFormedCredential('one')).toBe(false);
  });

  it('rejects a token with an empty payload segment', () => {
    expect(isWellFormedCredential('a..c')).toBe(false);
  });

  it('rejects a token whose payload is not valid JSON', () => {
    expect(isWellFormedCredential('a.!!!notbase64!!!.c')).toBe(false);
  });

  it('rejects a token whose payload has no surface_id', () => {
    expect(isWellFormedCredential(jwt({ sub: 'acc' }))).toBe(false);
  });

  it('accepts a well-formed token', () => {
    expect(isWellFormedCredential(jwt({ surface_id: 'web-1' }))).toBe(true);
  });
});

describe('loadCredential', () => {
  beforeEach(() => clearCredential());

  it('returns null when nothing is stored', () => {
    expect(loadCredential()).toBeNull();
  });

  it('returns the stored value when well-formed', () => {
    const token = jwt({ surface_id: 'web-1' });
    saveCredential(token);
    expect(loadCredential()).toBe(token);
  });

  it('self-heals: clears + returns null for a malformed stored value', () => {
    window.localStorage.setItem('patch.credential.v1', 'garbage');
    expect(loadCredential()).toBeNull();
    expect(window.localStorage.getItem('patch.credential.v1')).toBeNull();
  });

  it('returns null if localStorage access throws', () => {
    const spy = vi.spyOn(window.localStorage.__proto__, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadCredential()).toBeNull();
    spy.mockRestore();
  });
});

describe('maybeAcceptDevCredential', () => {
  const originalHref = window.location.href;

  afterEach(() => {
    clearCredential();
    window.history.replaceState({}, '', originalHref);
  });

  it('in DEV: returns null when no ?credential param is present', () => {
    window.history.replaceState({}, '', '/?foo=bar');
    expect(maybeAcceptDevCredential()).toBeNull();
  });

  it('in DEV: persists + strips the ?credential param and returns the jwt', () => {
    const token = jwt({ surface_id: 'web-9' });
    window.history.replaceState({}, '', `/?credential=${encodeURIComponent(token)}&keep=1`);
    const result = maybeAcceptDevCredential();
    expect(result).toBe(token);
    expect(loadCredential()).toBe(token);
    const url = new URL(window.location.href);
    expect(url.searchParams.has('credential')).toBe(false);
    expect(url.searchParams.get('keep')).toBe('1');
  });

  it('in production: ignores the ?credential param and warns', () => {
    const token = jwt({ surface_id: 'web-9' });
    window.history.replaceState({}, '', `/?credential=${encodeURIComponent(token)}`);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('DEV', false);
    const result = maybeAcceptDevCredential();
    vi.unstubAllEnvs();
    expect(result).toBeNull();
    expect(loadCredential()).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('dev-only'));
    warnSpy.mockRestore();
  });

  it('in production: silently does nothing when no ?credential param is present', () => {
    window.history.replaceState({}, '', '/?foo=bar');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('DEV', false);
    const result = maybeAcceptDevCredential();
    vi.unstubAllEnvs();
    expect(result).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe('takeHandedCredential (the desktop shell hands over its credential, spec/05 § Desktop first run)', () => {
  const originalHref = window.location.href;
  const token = jwt({ surface_id: 'desk-1' });
  const inShell = (handed: string | null): void => {
    (window as unknown as { patch?: unknown }).patch = { takeCredential: async () => handed };
  };

  afterEach(() => {
    clearCredential();
    delete (window as unknown as { patch?: unknown }).patch;
    window.history.replaceState({}, '', originalHref);
  });

  it('gives what the shell hands over, and nothing in a browser', async () => {
    expect(await takeHandedCredential()).toBeNull();
    inShell(token);
    expect(await takeHandedCredential()).toBe(token);
  });

  it('never takes one from the address, which any link can set', async () => {
    inShell(null);
    window.history.replaceState({}, '', `/app/?#credential=${token}`);
    expect(await takeHandedCredential()).toBeNull();
  });

  it('refuses a handover that is not a credential, loudly', async () => {
    inShell('abc.def');
    await expect(takeHandedCredential()).rejects.toThrow(/not a credential/);
  });

  it('keeps neither the credential nor the device key in page storage when the shell keeps them', async () => {
    let kept: string | null = token;
    const changed = new Set<() => void>();
    const signIn = {
      credential: () => kept,
      save: (next: string | null) => void (kept = next),
      onChange: (cb: () => void) => {
        changed.add(cb);
        return () => void changed.delete(cb);
      },
      devicePublicKey: 'shell-key',
      sign: (m: string) => `signed(${m})`,
    };
    window.localStorage.clear();
    (window as unknown as { patch?: unknown }).patch = { signIn };
    expect(await takeHandedCredential()).toBe(token);
    expect(loadCredential()).toBe(token);
    const renewed = jwt({ surface_id: 'desk-1', iat: 2 });
    saveCredential(renewed);
    expect(kept).toBe(renewed);
    expect(await devicePublicKey()).toBe('shell-key');
    expect(await signWithDeviceKey('proof')).toBe('signed(proof)');
    const heard = vi.fn();
    const stop = onCredentialChange(heard);
    changed.forEach((cb) => cb());
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    expect(changed.size).toBe(0);
    expect(window.localStorage).toHaveLength(0);
    clearCredential();
    expect(kept).toBeNull();
    expect(loadCredential()).toBeNull();
  });

  it('tells an older shell when it stores a credential, so a relaunch hands over this one', () => {
    const sync = vi.fn();
    (window as unknown as { patch: unknown }).patch = { syncCredential: sync };
    const token = jwt({ surface_id: 'desk-1' });
    saveCredential(token);
    expect(sync).toHaveBeenCalledWith(token);
    delete (window as unknown as { patch?: unknown }).patch;
  });
});

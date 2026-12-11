// The credential link pairs a phone without a scanned code. The form the test
// kit documents (design/_kit/phone/README.md) is read from that file, so the
// kit's steps cannot drift from what the app accepts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import { loadCredential } from '../src/lib/credential';
import { clearRoute, getRoute } from '../src/config';
import { acceptCredentialLink } from '../src/lib/credentialLink';

const boot = vi.hoisted(() => ({ bootstrap: vi.fn(async () => undefined), teardown: vi.fn() }));
vi.mock('../src/lib/bootstrap', () => boot);

import { redirectSystemPath } from '../app/+native-intent';

const KIT = readFileSync(join(__dirname, '../../../design/_kit/phone/README.md'), 'utf8');

/** The kit's link, with its placeholder filled in. */
function documentedLink(credential: string): string {
  const m = /`(patch:\/\/[^`]*credential=<credential>[^`]*)`/.exec(KIT);
  if (!m?.[1]) throw new Error('design/_kit/phone/README.md no longer documents a credential link');
  return m[1].replace('<credential>', credential);
}

beforeEach(() => {
  __clearAllMmkv();
  clearRoute();
  vi.clearAllMocks();
});

describe('credential link', () => {
  it('the documented link pairs on a cold start and opens the app start, not an unknown route', () => {
    expect(redirectSystemPath({ path: documentedLink('a.b.c'), initial: true })).toBe('/');
    expect(loadCredential()).toBe('a.b.c');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'http://10.0.2.2:23000' });
    expect(boot.bootstrap).not.toHaveBeenCalled();
  });

  it('opened while the app runs, it pairs and starts the app again on the new credential', () => {
    expect(redirectSystemPath({ path: documentedLink('d.e.f'), initial: false })).toBe('/');
    expect(loadCredential()).toBe('d.e.f');
    expect(boot.teardown).toHaveBeenCalledTimes(1);
    expect(boot.bootstrap).toHaveBeenCalledTimes(1);
  });

  it('older links that put something else, or nothing, before the query still pair', () => {
    for (const url of [
      'patch://x?credential=old.one&server=https%3A%2F%2Fs.test',
      'patch://?credential=old.two&server=https%3A%2F%2Fs.test',
    ]) {
      expect(redirectSystemPath({ path: url, initial: true })).toBe('/');
      expect(loadCredential()).toBe(url.includes('old.one') ? 'old.one' : 'old.two');
    }
  });

  it('leaves the route alone when the link names no server', () => {
    expect(acceptCredentialLink('patch://pair?credential=a.b.c')).toBe(true);
    expect(getRoute()).toBeNull();
  });

  it('opens no screen for a call or voice-note link, which the root layout acts on', () => {
    for (const path of ['patch:///call?chat=thread_manager', 'patch://voice-note?chat=c1']) {
      expect(redirectSystemPath({ path, initial: false })).toBeNull();
      expect(redirectSystemPath({ path, initial: true })).toBe('/');
    }
  });

  it('passes every other link through untouched', () => {
    expect(redirectSystemPath({ path: 'patch://chats/c1', initial: true })).toBe(
      'patch://chats/c1',
    );
    expect(loadCredential()).toBeNull();
  });
});

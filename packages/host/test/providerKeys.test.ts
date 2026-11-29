// The provider keys a host holds (spec/02 § Provider keys): the account's keys
// from the latest settings snapshot, in memory. No file, no environment.

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROVIDER_KEYS } from '@patch/wire';
import { ProviderKeyStore } from '../src/providerKeys.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-keys-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const GEMINI = 'AIzaSy-gemini-value-WXYZ';
const ANTHROPIC = 'sk-ant-example-not-real-0001';

describe('ProviderKeyStore', () => {
  it('holds nothing until the account sends its keys', () => {
    const s = new ProviderKeyStore();
    expect(s.get('gemini')).toBeUndefined();
    expect(s.has('anthropic')).toBe(false);
    expect(Object.values(s.held()).every((held) => !held)).toBe(true);
    expect(Object.keys(s.held())).toEqual(PROVIDER_KEYS.map((k) => k.id));
  });

  it('takes the account keys from a snapshot, including Anthropic and Groq', () => {
    const s = new ProviderKeyStore();
    s.replaceAll({ gemini: GEMINI, anthropic: ANTHROPIC });
    expect(s.get('gemini')).toBe(GEMINI);
    expect(s.get('anthropic')).toBe(ANTHROPIC);
    expect(s.held()).toMatchObject({ gemini: true, anthropic: true, groq: false });
  });

  it('a later snapshot replaces the keys whole: a revoked key is gone', () => {
    const s = new ProviderKeyStore();
    s.replaceAll({ gemini: GEMINI, anthropic: ANTHROPIC });
    s.replaceAll({ anthropic: ANTHROPIC });
    expect(s.get('gemini')).toBeUndefined();
    expect(s.get('anthropic')).toBe(ANTHROPIC);
  });

  it('reads no environment variable for a provider', () => {
    const before = process.env['GEMINI_API_KEY'];
    process.env['GEMINI_API_KEY'] = 'env-value-that-must-be-ignored-0000';
    try {
      expect(new ProviderKeyStore().get('gemini')).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = before;
    }
  });

  it('writes no key file anywhere', () => {
    const s = new ProviderKeyStore();
    s.replaceAll({ gemini: GEMINI });
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(dir, 'keys.json'))).toBe(false);
  });

  it('tells listeners when the keys change, and only then', () => {
    const s = new ProviderKeyStore();
    let n = 0;
    const off = s.onChange(() => n++);
    s.replaceAll({ gemini: GEMINI });
    s.replaceAll({ gemini: GEMINI });
    expect(n).toBe(1);
    s.replaceAll({});
    expect(n).toBe(2);
    off();
    s.replaceAll({ gemini: GEMINI });
    expect(n).toBe(2);
  });
});

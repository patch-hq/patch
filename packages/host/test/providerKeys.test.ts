// The provider keys a host may use (spec/02 § Provider keys): it is told which
// exist, asks the server for a value as it uses it, and forgets it once idle.
// No file, no environment.

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_KEYS } from '@patch/wire';
import { KEEP_IDLE_MS, ProviderKeyStore } from '../src/providerKeys.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-keys-'));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const GEMINI = 'AIzaSy-gemini-value-WXYZ';
const rev = (id: string, r = '1') => ({ id, rev: r });

function store() {
  const values: Record<string, string> = { gemini: GEMINI };
  const asked: string[] = [];
  const keys = new ProviderKeyStore(async (id) => {
    asked.push(id);
    const value = values[id];
    if (value === undefined) throw new Error('refused');
    return { value };
  });
  return { keys, values, asked };
}

describe('ProviderKeyStore', () => {
  it('asks for nothing until the account says it has a key', async () => {
    const { keys, asked } = store();
    expect(await keys.get('gemini')).toBeUndefined();
    expect(asked).toEqual([]);
    expect(Object.keys(keys.held())).toEqual(PROVIDER_KEYS.map((k) => k.id));
  });

  it('knows which keys exist without holding one, and asks when one is used', async () => {
    const { keys, asked } = store();
    keys.replaceAll([rev('gemini')]);
    expect(keys.has('gemini')).toBe(true);
    expect(asked).toEqual([]);
    expect(await keys.get('gemini')).toBe(GEMINI);
    expect(await keys.get('gemini')).toBe(GEMINI);
    expect(asked).toEqual(['gemini']);
  });

  it('forgets a key once nothing has used it for a while', async () => {
    const { keys, asked } = store();
    keys.replaceAll([rev('gemini')]);
    await keys.get('gemini');
    vi.advanceTimersByTime(KEEP_IDLE_MS);
    await keys.get('gemini');
    expect(asked).toEqual(['gemini', 'gemini']);
  });

  it('asks again for a changed key, and not at all for a revoked one', async () => {
    const { keys, values, asked } = store();
    keys.replaceAll([rev('gemini')]);
    await keys.get('gemini');
    values['gemini'] = 'AIzaSy-new-value';
    keys.replaceAll([rev('gemini', '2')]);
    expect(await keys.get('gemini')).toBe('AIzaSy-new-value');
    keys.replaceAll([]);
    expect(await keys.get('gemini')).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  it('a refusal is not remembered', async () => {
    const { keys, values } = store();
    keys.replaceAll([rev('groq')]);
    await expect(keys.get('groq')).rejects.toThrow('refused');
    values['groq'] = 'gsk_value';
    expect(await keys.get('groq')).toBe('gsk_value');
  });

  it('writes no key file anywhere', async () => {
    const { keys } = store();
    keys.replaceAll([rev('gemini')]);
    await keys.get('gemini');
    expect(readdirSync(dir)).toEqual([]);
    expect(existsSync(join(dir, 'keys.json'))).toBe(false);
  });

  it('tells listeners when the keys change, and only then', () => {
    const { keys } = store();
    let n = 0;
    const off = keys.onChange(() => n++);
    keys.replaceAll([rev('gemini')]);
    keys.replaceAll([rev('gemini')]);
    expect(n).toBe(1);
    keys.replaceAll([]);
    expect(n).toBe(2);
    off();
    keys.replaceAll([rev('gemini')]);
    expect(n).toBe(2);
  });
});

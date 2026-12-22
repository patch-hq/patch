// The content store (BUILD-PLAN § 2): text kept once under its hash, held by reference, collected
// when nothing references it, and never served to a chat that does not hold it.

import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { ContextStore, sha256 } from '../../src/context/store.js';

const silent = pino({ level: 'silent' });
const fresh = (): { dir: string; store: ContextStore } => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-context-'));
  return { dir, store: new ContextStore(dir, silent) };
};

describe('ContextStore', () => {
  it('keeps text once under its sha256, however often it is put', () => {
    const { store } = fresh();
    const a = store.put('# CLAUDE.md');
    const b = store.put('# CLAUDE.md');
    expect(a.hash).toBe(sha256('# CLAUDE.md'));
    expect(b.hash).toBe(a.hash);
    expect(store.blobCount()).toBe(1);
    expect(store.read(a.hash)!.toString('utf8')).toBe('# CLAUDE.md');
  });

  it('reads nothing for a hash it does not hold or that is not a hash', () => {
    const { store } = fresh();
    expect(store.read('a'.repeat(64))).toBeNull();
    expect(store.read('../../etc/passwd')).toBeNull();
  });

  it('serves a hash only to a chat whose manifests name it', () => {
    const { store } = fresh();
    const { hash } = store.put('secret');
    store.recordManifest('c1', 'm1', [hash]);
    expect(store.holds('c1', hash)).toBe(true);
    expect(store.holds('c2', hash)).toBe(false);
  });

  it('collects by reference count: a blob two chats hold goes only when both let go', () => {
    const { store } = fresh();
    const shared = store.put('shared CLAUDE.md').hash;
    const only = store.put('only c1').hash;
    store.recordManifest('c1', 'm1', [shared, only]);
    store.recordManifest('c2', 'm2', [shared]);
    expect(store.refCount(shared)).toBe(2);
    store.release('c1');
    expect(store.refCount(shared)).toBe(1);
    expect(store.read(shared)).not.toBeNull();
    expect(store.read(only)).toBeNull();
    store.release('c2');
    expect(store.read(shared)).toBeNull();
    expect(store.blobCount()).toBe(0);
  });

  it('gc removes blobs nothing references, and keeps what is referenced', () => {
    const { store } = fresh();
    const kept = store.put('kept').hash;
    store.put('orphan');
    store.recordManifest('c1', 'm1', [kept]);
    expect(store.gc()).toBe(1);
    expect(store.blobCount()).toBe(1);
    expect(store.read(kept)).not.toBeNull();
  });

  it('remembers what each chat was last given across a restart', () => {
    const { dir, store } = fresh();
    store.recordManifest('c1', 'abc', []);
    expect(new ContextStore(dir, silent).lastManifest('c1')).toBe('abc');
  });

  it('a damaged index is set aside and logged, and the store carries on empty', () => {
    const { dir, store } = fresh();
    store.recordManifest('c1', 'abc', []);
    writeFileSync(join(dir, 'index.json'), '{ not json');
    const errors: unknown[] = [];
    const logger = pino({ level: 'error' }, { write: (m: string) => errors.push(JSON.parse(m)) });
    const reopened = new ContextStore(dir, logger);
    expect(reopened.lastManifest('c1')).toBeUndefined();
    expect(errors).toHaveLength(1);
    expect(readdirSync(dir).some((f) => f.startsWith('index.json.corrupt-'))).toBe(true);
  });
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { hostProofHolds } from '@patch/auth';
import { hostIdentityPath, loadOrCreateHostIdentity } from '../src/identity.js';
import { readDaemonKey } from '../src/registration.js';
import { ServerCredential } from '../src/serverCredential.js';

describe('the credential a host dials with', () => {
  let home: string;
  const error = vi.fn();
  const logger = { error } as unknown as Logger;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'patch-credential-'));
    error.mockReset();
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('is signed with the key the host registered, and the one that replaces it is saved and signed next', () => {
    const { publicKey } = loadOrCreateHostIdentity(home);
    const credential = new ServerCredential(home, 'first', logger);
    credential.replace('second');
    expect(credential.current()).toBe('second');
    expect(readDaemonKey(home)).toBe('second');
    const proof = credential.proof()!;
    expect(hostProofHolds(proof, { credential: 'second', publicKey, now: proof.at })).toBe(true);
    expect(hostProofHolds(proof, { credential: 'first', publicKey, now: proof.at })).toBe(false);
  });

  it('goes unsigned from a host with no key, or one it cannot read, and still dials', () => {
    const credential = new ServerCredential(home, 'first', logger);
    expect(credential.proof()).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    writeFileSync(hostIdentityPath(home), '{}');
    expect(credential.proof()).toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
    expect(credential.current()).toBe('first');
  });

  it('stays the last one when the new one cannot be saved', () => {
    const credential = new ServerCredential(join(home, 'file', 'x'), 'first', logger);
    writeFileSync(join(home, 'file'), '');
    credential.replace('second');
    expect(credential.current()).toBe('first');
    expect(error).toHaveBeenCalledOnce();
  });
});

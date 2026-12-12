// A chat has a ledger per branch (spec/02 § Chat sessions): the root branch keeps the name a chat's ledger
// had before branches had their own, any other branch's sits beside it, and a ledger written before
// branches had their own goes to the branch that was active.

import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  adoptUnstampedLedger,
  anyLedgerOwes,
  Ledger,
  ledgerPath,
  messageUuid,
} from '../src/session/ledger.js';

const dirs: string[] = [];
const chatDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ledgers-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const owing = (branchId?: string): string =>
  JSON.stringify({
    ...(branchId !== undefined ? { branchId } : {}),
    entries: [
      {
        localId: 'm1',
        uuid: messageUuid('m1'),
        mode: 'normal',
        content: 'hello',
        state: 'accepted',
        acceptedAt: 1,
        turn: {},
      },
    ],
  });

describe('a branch’s ledger', () => {
  it('is session.json for the root and a file of its own for any other branch', () => {
    expect(ledgerPath('/c', 'b0', 'b0')).toBe('/c/session.json');
    expect(ledgerPath('/c', 'b1', 'b0')).toBe('/c/session.b1.json');
  });

  it('records the branch it belongs to, and two branches never share entries', () => {
    const dir = chatDir();
    const root = new Ledger(ledgerPath(dir, 'b0', 'b0'), 'b0', () => 1);
    const side = new Ledger(ledgerPath(dir, 'b1', 'b0'), 'b1', () => 1);
    root.accept({ localId: 'r', uuid: messageUuid('r'), mode: 'normal', content: 'x' });
    side.accept({ localId: 's', uuid: messageUuid('s'), mode: 'normal', content: 'y' });
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
      branchId: 'b0',
    });
    expect(JSON.parse(readFileSync(join(dir, 'session.b1.json'), 'utf8'))).toMatchObject({
      branchId: 'b1',
    });
    expect(root.in('accepted').map((e) => e.localId)).toEqual(['r']);
    expect(side.in('accepted').map((e) => e.localId)).toEqual(['s']);
  });

  it('is found owing whichever branch holds the message', () => {
    const dir = chatDir();
    expect(anyLedgerOwes(dir)).toBe(false);
    writeFileSync(join(dir, 'session.b1.json'), owing('b1'));
    expect(anyLedgerOwes(dir)).toBe(true);
  });
});

describe('a ledger written before branches had their own', () => {
  it('moves to the branch that was active when that was not the root', () => {
    const dir = chatDir();
    writeFileSync(join(dir, 'session.json'), owing());
    adoptUnstampedLedger(dir, 'b0', 'b2');
    expect(existsSync(join(dir, 'session.json'))).toBe(false);
    expect(existsSync(join(dir, 'session.b2.json'))).toBe(true);
  });

  it('stays the root’s when the root was the active branch', () => {
    const dir = chatDir();
    writeFileSync(join(dir, 'session.json'), owing());
    adoptUnstampedLedger(dir, 'b0', 'b0');
    expect(existsSync(join(dir, 'session.json'))).toBe(true);
  });

  it('is left alone once it names its branch', () => {
    const dir = chatDir();
    writeFileSync(join(dir, 'session.json'), owing('b0'));
    adoptUnstampedLedger(dir, 'b0', 'b2');
    expect(existsSync(join(dir, 'session.json'))).toBe(true);
    expect(existsSync(join(dir, 'session.b2.json'))).toBe(false);
  });
});

// A chat has a ledger per branch (spec/02 § Chat sessions): the root branch keeps `session.json`, any
// other branch's sits beside it.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anyLedgerOwes, Ledger, ledgerPath, messageUuid } from '../src/session/ledger.js';

const dirs: string[] = [];
const chatDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ledgers-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const owing = (branchId: string): string =>
  JSON.stringify({
    branchId,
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

describe('a message that goes again', () => {
  const ledgerWith = (state: 'handed' | 'started') => {
    const ledger = new Ledger(ledgerPath(chatDir(), 'b0', 'b0'), 'b0', () => 1);
    ledger.accept({ localId: 'm', uuid: messageUuid('m'), mode: 'normal', content: 'x' });
    ledger.advance(messageUuid('m'), state);
    return ledger;
  };

  it('has a new name each time it was begun, and remembers the ones before', () => {
    const ledger = ledgerWith('started');
    ledger.retry(ledger.in('started'));
    const second = ledger.in('accepted')[0]!.uuid;
    ledger.advance(second, 'cancelled');
    expect(ledger.revive()).toMatchObject({ localId: 'm', pastUuids: [messageUuid('m'), second] });
    expect(new Set([messageUuid('m'), second, ledger.in('accepted')[0]!.uuid]).size).toBe(3);
  });

  it('keeps its name when it was never begun', () => {
    const ledger = ledgerWith('handed');
    ledger.retry(ledger.in('handed'));
    const [again] = ledger.in('accepted');
    expect(again!.uuid).toBe(messageUuid('m'));
    expect(again!.pastUuids).toBeUndefined();
  });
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

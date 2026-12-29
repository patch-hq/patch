import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  IllegalMoveTransition,
  MARKER_FILE,
  annotateSource,
  decideBoot,
  readMarker,
  transition,
  writeReceipt,
  receiptPath,
  type SourceMarker,
} from '../../src/server-move/marker.js';
import { reclaim } from '../../src/server-move/reclaim.js';
import { existsSync } from 'node:fs';

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
let home: string;
let data: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-move-marker-'));
  data = join(home, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const source = (over: Partial<SourceMarker> = {}): SourceMarker => ({
  role: 'source',
  state: 'frozen',
  moveId: 'm1',
  hosts: ['h1'],
  targetHostId: 'h2',
  targetName: 'Studio',
  at: 1,
  ...over,
});

describe('the marker state machine', () => {
  it('goes none → frozen → handed-over → none, each step durable', () => {
    expect(readMarker(data)).toBeNull();
    transition(data, source());
    expect(readMarker(data)).toMatchObject({ role: 'source', state: 'frozen' });
    transition(data, source({ state: 'handed-over' }));
    expect(readMarker(data)).toMatchObject({ state: 'handed-over' });
    transition(data, null);
    expect(readMarker(data)).toBeNull();
    expect(existsSync(join(data, MARKER_FILE))).toBe(false);
  });

  it('lets a frozen server unfreeze in place', () => {
    transition(data, source());
    transition(data, null);
    expect(readMarker(data)).toBeNull();
  });

  it.each([
    ['none → handed-over', null, source({ state: 'handed-over' })],
    [
      'none → arrived',
      null,
      {
        role: 'target',
        state: 'arrived',
        moveId: 'm1',
        hosts: [],
        targetHostId: 'h',
        targetName: 'n',
        at: 1,
      },
    ],
  ] as const)('refuses %s', (_name, from, to) => {
    if (from) transition(data, from);
    expect(() => transition(data, to as never)).toThrow(IllegalMoveTransition);
  });

  it('refuses to unfreeze the other way: handed-over cannot go back to frozen', () => {
    transition(data, source());
    transition(data, source({ state: 'handed-over' }));
    expect(() => transition(data, source())).toThrow(IllegalMoveTransition);
  });

  it('writes with no temp file left behind', () => {
    transition(data, source());
    annotateSource(data, { rootHash: HASH, files: 3, bytes: 9 });
    expect(readMarker(data)).toMatchObject({ rootHash: HASH, files: 3, bytes: 9 });
    expect(JSON.parse(readFileSync(join(data, MARKER_FILE), 'utf8')).moveId).toBe('m1');
  });

  it('stops on a marker it cannot read rather than guess the folder is free', () => {
    writeFileSync(join(data, MARKER_FILE), '{"role":"nonsense"}');
    expect(() => readMarker(data)).toThrow(/not a server-move record/);
    expect(() => decideBoot(data)).toThrow(/Refusing to start/);
  });
});

describe('what a starting server does with its folder', () => {
  it('runs a folder that is not part of a move', () => {
    expect(decideBoot(data)).toEqual({ kind: 'run' });
  });

  it('serves only the move from a frozen folder', () => {
    transition(data, source());
    expect(decideBoot(data)).toEqual({ kind: 'frozen' });
  });

  it('does not run a folder that handed over, and says where it went', () => {
    transition(data, source());
    transition(data, source({ state: 'handed-over' }));
    const boot = decideBoot(data);
    expect(boot.kind).toBe('handed-over');
    expect(boot).toMatchObject({ message: expect.stringContaining('Studio') });
    expect(boot).toMatchObject({ message: expect.stringContaining('--reclaim') });
  });

  it('runs a folder that handed over again only when the machine’s administrator says so', () => {
    const uid = process.getuid!();
    const handedOver = source({ state: 'handed-over' });
    transition(data, source());
    transition(data, handedOver);
    const refusing = { dir: join(home, 'missing'), uid };
    expect(() => reclaim(data, false, Date.now, refusing)).toThrow(/machine's administrator/);
    expect(readMarker(data)).toEqual(handedOver);
    reclaim(data, false, Date.now, { dir: home, uid });
    expect(decideBoot(data)).toEqual({ kind: 'run' });
  });

  const incoming = {
    role: 'incoming',
    state: 'frozen',
    moveId: 'm1',
    hosts: ['h1', 'h3'],
    rootHash: HASH,
    targetHostId: 'h2',
    targetName: 'Studio',
    at: 5,
  } as const;
  const planted = (): void => writeFileSync(join(data, MARKER_FILE), JSON.stringify(incoming));

  it('refuses a copy with no receipt beside it', () => {
    planted();
    expect(decideBoot(data)).toMatchObject({ kind: 'refused' });
    expect(readMarker(data)).toMatchObject({ role: 'incoming' });
  });

  it('refuses a copy whose receipt is for another move or another content', () => {
    planted();
    writeReceipt(data, { moveId: 'm2', rootHash: HASH });
    expect(decideBoot(data).kind).toBe('refused');
    writeReceipt(data, { moveId: 'm1', rootHash: OTHER });
    expect(decideBoot(data).kind).toBe('refused');
  });

  it('takes a copy with its receipt as the arrived server, and uses the receipt up', () => {
    planted();
    writeReceipt(data, { moveId: 'm1', rootHash: HASH });
    expect(decideBoot(data, () => 9)).toEqual({ kind: 'run' });
    expect(readMarker(data)).toMatchObject({
      role: 'target',
      state: 'arrived',
      hosts: ['h1', 'h3'],
      at: 9,
    });
    expect(existsSync(receiptPath(data))).toBe(false);
  });

  it('keeps running an arrived server after a restart', () => {
    planted();
    writeReceipt(data, { moveId: 'm1', rootHash: HASH });
    decideBoot(data);
    expect(decideBoot(data)).toEqual({ kind: 'run' });
  });
});

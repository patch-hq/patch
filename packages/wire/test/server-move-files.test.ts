import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ServerMoveFrozen } from '../src/server-move.js';
import { UnmovableEntry, buildManifest, rootOf } from '../src/server-move-files.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-manifest-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (rel: string, body: string, mode = 0o644): void => {
  const path = join(dir, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, mode);
};

describe('the manifest of a data folder', () => {
  it("leaves an account's own backups behind, and carries a folder of that name anywhere else", async () => {
    put('accounts/a/backups/snapshots/s1/patch.db', 'copy');
    put('accounts/a/chats/backups/x', 'kept');
    put('accounts/a/chat.log', 'one');
    const m = await buildManifest(dir, {});
    expect(m.entries.map((e) => e.path)).toEqual([
      'accounts/a/chat.log',
      'accounts/a/chats/backups/x',
    ]);
  });

  it('lists files in path order with size, mode and sha256', async () => {
    put('b.json', 'two');
    put('accounts/a/chat.log', 'one', 0o600);
    const m = await buildManifest(dir, {});
    expect(m.entries.map((e) => e.path)).toEqual(['accounts/a/chat.log', 'b.json']);
    expect(m.entries[0]).toMatchObject({ size: 3, mode: 0o600 });
    expect(m.entries[0]?.sha256).toHaveLength(64);
    expect(m).toMatchObject({ files: 2, bytes: 6 });
  });

  it('gives the same root wherever and in whatever order the folder was made', async () => {
    put('x/1', 'a');
    put('y/2', 'b');
    const first = await buildManifest(dir, { PATCH_RELAY_URL: 'wss://r' });
    const other = mkdtempSync(join(tmpdir(), 'patch-manifest-'));
    try {
      // The same file mode as `put`, so the machine's umask can't change the root.
      for (const [rel, body] of [
        ['y/2', 'b'],
        ['x/1', 'a'],
      ] as const) {
        mkdirSync(join(other, rel, '..'));
        writeFileSync(join(other, rel), body);
        chmodSync(join(other, rel), 0o644);
      }
      expect((await buildManifest(other, { PATCH_RELAY_URL: 'wss://r' })).rootHash).toBe(
        first.rootHash,
      );
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it.each([
    ['content', () => put('f', 'changed')],
    ['mode', () => chmodSync(join(dir, 'f'), 0o600)],
    ['a new file', () => put('g', '')],
    ['a new empty folder', () => mkdirSync(join(dir, 'empty'))],
  ])('changes the root when %s changes', async (_name, change) => {
    put('f', 'same');
    const before = (await buildManifest(dir, {})).rootHash;
    change();
    expect((await buildManifest(dir, {})).rootHash).not.toBe(before);
  });

  it('changes the root with the settings kept outside the folder', async () => {
    put('f', 'same');
    const a = (await buildManifest(dir, { PATCH_RELAY_URL: 'wss://one' })).rootHash;
    expect((await buildManifest(dir, { PATCH_RELAY_URL: 'wss://two' })).rootHash).not.toBe(a);
    expect((await buildManifest(dir, {})).rootHash).not.toBe(a);
  });

  it("carries an empty folder, and skips the move's own marker", async () => {
    mkdirSync(join(dir, 'pads'));
    put('server-move.json', '{}');
    const m = await buildManifest(dir, {});
    expect(m.entries).toEqual([expect.objectContaining({ path: 'pads', dir: true, size: 0 })]);
  });

  it('skips a link that stays inside the folder and refuses one that leaves it', async () => {
    put('real/a', 'a');
    symlinkSync(join(dir, 'real'), join(dir, 'alias'));
    expect((await buildManifest(dir, {})).entries.map((e) => e.path)).toEqual(['real/a']);
    symlinkSync(tmpdir(), join(dir, 'out'));
    await expect(buildManifest(dir, {})).rejects.toBeInstanceOf(UnmovableEntry);
  });

  it('is a function of the entries alone: rootOf agrees with the walk', async () => {
    put('f', 'x');
    const m = await buildManifest(dir, { K: 'v' });
    expect(rootOf(m.entries, { K: 'v' })).toBe(m.rootHash);
  });

  it('walks a folder of hundreds of files in order, however many folders deep', async () => {
    for (let d = 0; d < 10; d++) for (let f = 0; f < 40; f++) put(`d${d}/sub/f${f}`, `${d}-${f}`);
    const m = await buildManifest(dir, {});
    expect(m.files).toBe(400);
    expect(m.entries.map((e) => e.path)).toEqual([...m.entries.map((e) => e.path)].sort());
  }, 60_000);
});

it.each([
  { NODE_OPTIONS: '--require /tmp/x.js' },
  { PATCH_RELAY_URL: 'wss://relay.example\nNODE_OPTIONS=--require=/tmp/x.js' },
  { PATCH_RELAY_URL: 'not an address' },
])('a move carries no setting but the relay address, as in %j', (config) => {
  const frozen = { rootHash: 'a'.repeat(64), files: 0, bytes: 0, hosts: [] };
  const taken = (given: object) =>
    ServerMoveFrozen.safeParse({ ...frozen, moveId: 'm', config: given }).success;
  expect(taken({ PATCH_RELAY_URL: 'wss://relay.example' })).toBe(true);
  expect(taken(config)).toBe(false);
});

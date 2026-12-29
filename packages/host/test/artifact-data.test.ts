// spec/14 § Artifacts — Live data: the host follows the JSON file a page was published with.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArtifactDataFollower, readArtifactData } from '../src/artifactData.js';

describe('ArtifactDataFollower', () => {
  let dir: string;
  let file: string;
  let open: ArtifactDataFollower[] = [];
  const serverApi = vi.fn();
  const error = vi.fn();
  const roots = () => ({ folder: dir, extraRoots: [], barred: () => false });
  const page = () => ({ chatId: 'c1', artifactId: 'a1', absPath: file });
  const sent = () =>
    serverApi.mock.calls.map(([c]) => (c as { body: { data: unknown } }).body.data);
  const follower = () => {
    const f = new ArtifactDataFollower({
      file: join(dir, 'kept.json'),
      rootsOf: roots,
      serverApi,
      changing: () => undefined,
      logger: { error },
      pollMs: 20,
      retryMs: 60,
      brokenMs: 40,
    });
    open.push(f);
    return f;
  };
  const write = (v: string) => {
    writeFileSync(`${file}.new`, v);
    renameSync(`${file}.new`, file);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-data-'));
    file = join(dir, 'plan.json');
    write('{"n":1}');
    serverApi.mockReset().mockResolvedValue({ status: 200 });
    error.mockReset();
  });
  afterEach(() => {
    for (const f of open) f.close();
    open = [];
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends the data at once and at each change, however the file is written', async () => {
    await follower().follow(page(), { n: 1 });
    expect(serverApi).toHaveBeenCalledWith({
      method: 'PUT',
      path: '/api/chats/c1/artifacts/a1/data',
      body: { data: { n: 1 } },
    });
    await new Promise((r) => setTimeout(r, 60));
    write('{"n":2}');
    await vi.waitFor(() => expect(sent()).toEqual([{ n: 1 }, { n: 2 }]));
  });

  it('carries on after a host restart, with what changed meanwhile', async () => {
    const first = follower();
    await first.follow(page(), { n: 1 });
    first.close();
    write('{"n":3}');
    follower();
    await vi.waitFor(() => expect(sent().at(-1)).toEqual({ n: 3 }));
  });

  it('tries again when the server cannot be reached', async () => {
    await follower().follow(page(), { n: 1 });
    await new Promise((r) => setTimeout(r, 60));
    serverApi.mockRejectedValueOnce(new Error('link offline'));
    write('{"n":4}');
    await vi.waitFor(() =>
      expect(sent().filter((d) => (d as { n: number }).n === 4)).toHaveLength(2),
    );
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('tells the chat once of a file that stays broken, and leaves the page as it was', async () => {
    await follower().follow(page(), { n: 1 });
    await new Promise((r) => setTimeout(r, 60));
    write('{"n":');
    const bodies = () => serverApi.mock.calls.map(([c]) => (c as { body: object }).body);
    await vi.waitFor(() =>
      expect(bodies().at(-1)).toEqual({
        broken: expect.stringMatching(/\.json is not valid JSON$/),
      }),
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(bodies()).toHaveLength(2);
    write('{"n":5}');
    await vi.waitFor(() => expect(bodies().at(-1)).toEqual({ data: { n: 5 } }));
  });

  it('refuses a file outside the chat, of another kind, or that holds no object', () => {
    const outside = `${dir}-beside.json`;
    writeFileSync(outside, '{}');
    expect(() => readArtifactData(roots(), outside)).toThrow(/must resolve inside/);
    symlinkSync(outside, join(dir, 'link.json'));
    expect(() => readArtifactData(roots(), 'link.json')).toThrow(/must resolve inside/);
    rmSync(outside);
    writeFileSync(join(dir, 'a.txt'), '{}');
    expect(() => readArtifactData(roots(), 'a.txt')).toThrow(/\.json/);
    write('3');
    expect(() => readArtifactData(roots(), 'plan.json')).toThrow(/object or list/);
  });
});

// Which files are a chat's own, for the three tools that put one on a person's screen: a file is judged by
// where it really lies, and what is published is the file that was judged.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { ownFile, pinFile, placeForNewFile, readPinned } from '../src/chatFiles.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { testGate, type Asked } from './helpers/gate.js';

/** What a test does to the disk in the middle of a read: once, just after the first such call answers. */
type Act = (() => void) | undefined;
const midway = vi.hoisted((): { realpath?: Act; lstat?: Act } => ({}));

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  const watched = <F extends (...args: never[]) => unknown>(name: keyof typeof midway, call: F) =>
    ((...args) => {
      const answer = call(...args);
      const act = midway[name];
      midway[name] = undefined;
      act?.();
      return answer;
    }) as F;
  return {
    ...actual,
    realpathSync: Object.assign(
      (...args: Parameters<typeof actual.realpathSync>) => actual.realpathSync(...args),
      {
        native: watched('realpath', actual.realpathSync.native),
      },
    ),
    lstatSync: watched('lstat', actual.lstatSync),
  };
});

const SECRET = 'not for the chat';

let base: string;
let folder: string;
let elsewhere: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'patch-chat-files-')));
  folder = join(base, 'chat');
  elsewhere = join(base, 'elsewhere');
  mkdirSync(folder);
  mkdirSync(elsewhere);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('a file judged and read', () => {
  const roots = () => ({ folder, extraRoots: [], barred: () => false });

  it('reads the file that was judged when its name leads elsewhere by then', () => {
    writeFileSync(join(folder, 'mine.txt'), 'mine');
    writeFileSync(join(elsewhere, 'private.txt'), SECRET);
    symlinkSync(join(folder, 'mine.txt'), join(folder, 'name.txt'));
    const file = pinFile(roots(), 'name.txt');
    unlinkSync(join(folder, 'name.txt'));
    symlinkSync(join(elsewhere, 'private.txt'), join(folder, 'name.txt'));
    expect(file.own).toBe(true);
    expect(readPinned(file).toString()).toBe('mine');
  });

  it.each([
    ['a link', (at: string, other: string) => symlinkSync(other, at)],
    ['another file', (at: string, other: string) => renameSync(other, at)],
  ])('refuses when %s has taken its place', (_what, put) => {
    const at = join(folder, 'mine.txt');
    writeFileSync(at, 'mine');
    writeFileSync(join(elsewhere, 'private.txt'), SECRET);
    const file = pinFile(roots(), 'mine.txt');
    unlinkSync(at);
    put(at, join(elsewhere, 'private.txt'));
    expect(() => readPinned(file)).toThrow(/not the file that was checked/);
  });

  it('refuses when a folder on the way has become a link', () => {
    mkdirSync(join(folder, 'sub'));
    writeFileSync(join(folder, 'sub', 'a.txt'), 'mine');
    writeFileSync(join(elsewhere, 'a.txt'), SECRET);
    const file = pinFile(roots(), 'sub/a.txt');
    renameSync(join(folder, 'sub'), join(folder, 'old'));
    symlinkSync(elsewhere, join(folder, 'sub'));
    expect(() => readPinned(file)).toThrow(/not the file that was checked/);
  });

  it('refuses when a folder is a link for the open alone, and itself again when checked', () => {
    const [sub, old] = [join(folder, 'sub'), join(folder, 'old')];
    mkdirSync(sub);
    writeFileSync(join(sub, 'a.txt'), 'mine');
    writeFileSync(join(elsewhere, 'a.txt'), SECRET);
    const during = (use: () => unknown) => {
      midway.realpath = () => {
        renameSync(sub, old);
        symlinkSync(elsewhere, sub);
      };
      const back = () => {
        unlinkSync(sub);
        renameSync(old, sub);
      };
      midway.lstat = back;
      try {
        return use();
      } finally {
        if (midway.lstat === back) back();
        midway.lstat = undefined;
      }
    };
    expect(() => during(() => readPinned(pinFile(roots(), 'sub/a.txt')))).toThrow(
      /not the file that was/,
    );
    const file = pinFile(roots(), 'sub/a.txt');
    expect(() => during(() => readPinned(file))).toThrow(/not the file that was/);
    expect(readPinned(file).toString()).toBe('mine');
  });

  it('does not wait on a pipe', () => {
    execFileSync('mkfifo', [join(folder, 'pipe.txt')]);
    expect(() => pinFile(roots(), 'pipe.txt')).toThrow(/not a file/);
  });

  it('counts a root that is not there yet as holding nothing', () => {
    writeFileSync(join(elsewhere, 'a.txt'), 'x');
    const file = pinFile(
      { ...roots(), extraRoots: [join(base, 'none')] },
      join(elsewhere, 'a.txt'),
    );
    expect(file.own).toBe(false);
    expect(() => ownFile(roots(), file)).toThrow(/must resolve inside the chat folder/);
  });

  it('places a new file only where the folders on the way really keep it with the chat', () => {
    symlinkSync(elsewhere, join(folder, 'out'));
    expect(placeForNewFile(roots(), 'new/deep/a.html').realPath).toBe(
      join(folder, 'new', 'deep', 'a.html'),
    );
    expect(() => placeForNewFile(roots(), 'out/new/a.html')).toThrow(/must resolve inside/);
    expect(existsSync(join(elsewhere, 'new'))).toBe(false);
  });

  it('places no new file where no chat may write', () => {
    const asked: string[] = [];
    const barred = (path: string, op: 'read' | 'write') => {
      asked.push(`${op} ${path}`);
      return true;
    };
    expect(() => placeForNewFile({ ...roots(), barred }, 'new/a.html')).toThrow();
    expect(asked).toEqual([`write ${join(folder, 'new', 'a.html')}`]);
  });
});

/** Each tool, given a file whose name ends the way it needs. */
const tools = [
  ['view_file', '/internal/view_file', 'file_path'],
  ['patch_artifact', '/internal/artifact', 'path'],
  ['link_file', '/internal/link_file', 'file_path'],
] as const;

describe.each(tools)('%s', (tool, url, param) => {
  const named = tool === 'link_file' ? 'page.md' : 'page.html';
  let app: FastifyInstance;
  let chatId: string;
  let asked: Asked[];
  let published: string[];
  /** What happens between a person being asked and what they allowed being done. */
  let meanwhile: () => void;

  const open = async (chatFolder: string, person: 'approve' | 'deny' = 'approve') => {
    const gate = testGate(person);
    asked = gate.asked;
    published = [];
    meanwhile = () => {};
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(join(base, 'home')),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
    });
    chatId = await daemon.spawner.spawn({ folder: chatFolder, prompt: 'hi' });
    app = await buildControl(
      testControlDeps({
        daemon,
        gate: {
          ...gate,
          run: (id, work, opts) =>
            gate.run(
              id,
              {
                ...work,
                run: () => {
                  meanwhile();
                  return work.run();
                },
              },
              opts,
            ),
        },
        publishArtifact: async (req) => {
          published.push(req.html ?? Buffer.from(req.raw!.base64, 'base64').toString());
          return { url: `/api/chats/${req.chatId}/artifact/${req.artifactId}` };
        },
      }),
    );
  };
  afterEach(() => app.close());

  const show = (path: string) =>
    app.inject({ method: 'POST', url, headers: chatAuth(chatId), payload: { [param]: path } });

  const readsOf = (path: string) => [
    [{ action: 'computer.files', subject: { computer: 'd1', op: 'read', path } }],
  ];
  const uses = () => asked.map((a) => a.uses);

  const links: [string, () => string][] = [
    [
      'a link to a file',
      () => {
        symlinkSync(join(elsewhere, named), join(folder, named));
        return join(folder, named);
      },
    ],
    [
      'a link to a folder',
      () => {
        symlinkSync(elsewhere, join(folder, 'sub'));
        return join(folder, 'sub', named);
      },
    ],
    [
      'a chain of links',
      () => {
        symlinkSync(elsewhere, join(base, 'second'));
        symlinkSync(join(base, 'second'), join(folder, 'first'));
        symlinkSync(join(folder, 'first', named), join(folder, named));
        return join(folder, named);
      },
    ],
    ['a path straight to it', () => join(elsewhere, named)],
  ];

  it.each(links)(
    'asks about the real file when %s leads outside the chat, and shows nothing on a no',
    async (_how, name) => {
      writeFileSync(join(elsewhere, named), SECRET);
      const path = name();
      await open(folder, 'deny');
      const refused = await show(path);
      expect(refused.statusCode).toBe(403);
      expect(refused.body).not.toContain(SECRET);
      expect(published).toEqual([]);
      expect(uses()).toEqual(readsOf(join(elsewhere, named)));
    },
  );

  it('says nothing of what is outside the chat, or that nothing is, until a person allows it', async () => {
    writeFileSync(join(elsewhere, named), SECRET);
    mkdirSync(join(elsewhere, `folder-${named}`));
    const names = [named, `none-${named}`, `folder-${named}`];
    await open(folder, 'deny');
    const answers = new Set<string>();
    for (const name of names) {
      const { statusCode, body } = await show(join(elsewhere, name));
      answers.add(`${statusCode} ${body.replaceAll(name, 'NAME')}`);
    }
    expect([...answers]).toEqual([expect.stringMatching(/^403 /)]);
    expect(uses()).toEqual(names.flatMap((name) => readsOf(join(elsewhere, name))));
    await app.close();
    await open(folder);
    expect((await show(join(elsewhere, `none-${named}`))).statusCode).toBe(404);
    expect((await show(join(folder, `none-${named}`))).statusCode).toBe(404);
    expect(uses()).toHaveLength(1);
  });

  it('shows a file outside the chat once a person has allowed it', async () => {
    writeFileSync(join(elsewhere, named), SECRET);
    symlinkSync(join(elsewhere, named), join(folder, named));
    await open(folder);
    expect((await show(join(folder, named))).statusCode).toBe(200);
    expect(published).toEqual([expect.stringContaining(SECRET)]);
  });

  it('shows the approved file when the link is pointed at another after the yes', async () => {
    writeFileSync(join(elsewhere, named), 'approved');
    writeFileSync(join(elsewhere, `other-${named}`), SECRET);
    const link = join(folder, named);
    symlinkSync(join(elsewhere, named), link);
    await open(folder);
    meanwhile = () => {
      unlinkSync(link);
      symlinkSync(join(elsewhere, `other-${named}`), link);
    };
    expect((await show(link)).statusCode).toBe(200);
    expect(published).toEqual([expect.stringContaining('approved')]);
  });

  it('shows nothing when the approved file itself was swapped for a link', async () => {
    const file = join(elsewhere, named);
    writeFileSync(file, 'approved');
    writeFileSync(join(elsewhere, `other-${named}`), SECRET);
    await open(folder);
    meanwhile = () => {
      unlinkSync(file);
      symlinkSync(join(elsewhere, `other-${named}`), file);
    };
    expect((await show(file)).body).toContain('not the file that was checked');
    expect(published).toEqual([]);
  });

  it("never reads one of the host's own key files, whatever it is called and whoever would allow it", async () => {
    await open(folder);
    const key = join(base, 'home', 'local.key');
    writeFileSync(key, SECRET);
    symlinkSync(key, join(folder, named));
    const res = await show(join(folder, named));
    expect(res.body).toContain('keys and sign-ins');
    expect(asked).toEqual([]);
    expect(published).toEqual([]);
  });

  it('asks nothing for a link that stays inside the chat', async () => {
    writeFileSync(join(folder, `real-${named}`), 'mine');
    symlinkSync(join(folder, `real-${named}`), join(folder, named));
    await open(folder);
    expect((await show(join(folder, named))).statusCode).toBe(200);
    expect(published).toEqual([expect.stringContaining('mine')]);
    expect(asked).toEqual([]);
  });

  it('asks nothing when the chat folder is itself a link, by either of its names', async () => {
    writeFileSync(join(folder, named), 'mine');
    const alias = join(base, 'alias');
    symlinkSync(folder, alias);
    await open(alias);
    expect((await show(join(alias, named))).statusCode).toBe(200);
    expect((await show(join(folder, named))).statusCode).toBe(200);
    expect(published).toHaveLength(2);
    expect(asked).toEqual([]);
    expect(readFileSync(join(folder, named), 'utf8')).toBe('mine');
  });
});

// Synchronous file work and process spawns on the main thread, counted. On a host whose disk is slow every one of them
// is a freeze for every chat, so each is done once rather than repeatedly. The numbers are printed so a change that
// brings the work back shows up as a number, not only as a failure.

import { describe, it, expect, vi } from 'vitest';
import * as realFs from 'node:fs';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { rootBranchId } from '@patch/wire';

const reads: string[] = [];
const opens: string[] = [];
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    default: real,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      reads.push(String(path));
      return (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.readFileSync,
    openSync: ((path: unknown, ...rest: unknown[]) => {
      opens.push(String(path));
      return (real.openSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.openSync,
  };
});

const { createMemorySync } = await import('../src/memorySync.js');
const { skillsReloader } = await import('../src/projectSkills.js');
const { DetachedProcesses } = await import('../src/detachedProcess.js');
const { readProgressSince } = await import('../src/watch.js');
const { Daemon } = await import('../src/chatRunner.js');
const { chatDirOf, createMetaStore } = await import('../src/meta.js');
const { Ledger, messageUuid } = await import('../src/session/ledger.js');
const { withSessions } = await import('./support/sessions.js');
const { fakeAccountService, withAvailability } = await import('../src/testingAccountService.js');
const { encodeFolder } = await import('../src/history.js');

const since = (list: string[], from: number, part: string): number =>
  list.slice(from).filter((p) => p.includes(part)).length;

describe('memory sync reports a folder it already found in step without reading it again', () => {
  it('reads every memory file once, then none until one changes', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sync-io-mem-')));
    const folder = join(root, 'work', 'proj');
    mkdirSync(folder, { recursive: true });
    const sent: WireEvent[] = [];
    const sync = createMemorySync({
      hostId: 'h1',
      logger: pino({ level: 'silent' }),
      projectsRoot: join(root, 'projects'),
      manifestPath: join(root, 'memory-manifest.json'),
      send: (e) => sent.push(e),
    });
    await sync.prepare(folder);
    const dir = encodeFolder(folder);
    const key = (sent.find((e) => e.type === 'host.memory_sync') as { scope: string }).scope;
    const FILES = 200;
    const entries = Array.from({ length: FILES }, (_, i) => ({
      id: `m${i}`,
      scope: key,
      rev: 1,
      file: `note_${i}.md`,
      text: `---\nname: n${i}\ndescription: d\ntype: user\n---\n\nbody ${i}\n`,
    }));
    sync.apply({ type: 'memory.changes', seq: 1, entries, done: true } as never);

    const at = reads.length;
    for (let i = 0; i < 10; i++) sync.afterTurn(folder);
    const memoryReads = since(reads, at, `${dir}/memory/note_`);
    console.info(`memory report ×10 over ${FILES} files: ${memoryReads} file reads`);
    expect(memoryReads).toBe(FILES);
    expect(sent.filter((e) => e.type === 'host.memory_up')).toHaveLength(0);

    // A file edited here is read and sent.
    const edited = join(root, 'projects', dir, 'memory', 'note_3.md');
    writeFileSync(edited, 'changed locally and a different size\n');
    sync.afterTurn(folder);
    expect(sent.filter((e) => e.type === 'host.memory_up')).toHaveLength(1);
  });
});

describe('skills are checked at every tool boundary without opening them', () => {
  it('stats each skill file and reads none', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sync-io-skills-')));
    const SKILLS = 30;
    for (let i = 0; i < SKILLS; i++) {
      const d = join(home, '.claude', 'skills', `s${i}`);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'SKILL.md'), `---\nname: s${i}\ndescription: skill ${i}\n---\nbody\n`);
    }
    const reload = vi.fn(async () => {});
    const check = skillsReloader(undefined, reload, home);
    const at = reads.length;
    for (let i = 0; i < 20; i++) await check();
    const skillReads = since(reads, at, 'SKILL.md');
    console.info(`skills checked ×20 over ${SKILLS} skills: ${skillReads} file reads`);
    expect(skillReads).toBe(0);
    expect(reload).not.toHaveBeenCalled();

    // An edit is still noticed.
    writeFileSync(
      join(home, '.claude', 'skills', 's4', 'SKILL.md'),
      '---\ndescription: new\n---\n',
    );
    await check();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a watch poll does not ask ps about a process that already matched', () => {
  it('spawns ps once for a process that stays alive, and again when asked fresh', () => {
    let spawns = 0;
    const detached = new DetachedProcesses({
      isAlive: () => true,
      processStart: () => {
        spawns += 1;
        return 'Mon Dec 28 10:00:00 2026';
      },
    });
    const ref = { pid: 4242, pidStart: 'Mon Dec 28 10:00:00 2026' };
    for (let i = 0; i < 100; i++) expect(detached.isOurs(ref)).toBe(true);
    console.info(`watch poll ×100 of one re-attached process: ${spawns} ps spawns`);
    expect(spawns).toBe(1);
    detached.isOurs(ref, true);
    expect(spawns).toBe(2);
  });

  it('asks again once the process has died, so a reused pid is not taken for it', () => {
    let alive = true;
    let start = 'A';
    const detached = new DetachedProcesses({ isAlive: () => alive, processStart: () => start });
    expect(detached.isOurs({ pid: 7, pidStart: 'A' })).toBe(true);
    alive = false;
    expect(detached.isOurs({ pid: 7, pidStart: 'A' })).toBe(false);
    alive = true;
    start = 'B';
    expect(detached.isOurs({ pid: 7, pidStart: 'A' })).toBe(false);
  });
});

describe('a watch poll opens its output file only when it moved', () => {
  it('opens it once for twenty polls of a quiet file', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sync-io-watch-')));
    const out = join(dir, 'out.log');
    writeFileSync(out, 'one\ntwo\n');
    const at = opens.length;
    let known: ReturnType<typeof readProgressSince> | undefined;
    for (let i = 0; i < 20; i++) known = readProgressSince(out, known);
    const n = since(opens, at, out);
    console.info(`watch progress ×20 of a quiet output file: ${n} opens`);
    expect(n).toBe(1);
    expect(known?.progress.lastLine).toBe('two');
    writeFileSync(out, 'one\ntwo\nthree\n');
    expect(readProgressSince(out, known).progress.lastLine).toBe('three');
  });
});

describe('start-up gives the loop back between chats', () => {
  it('holds the loop for a fraction of the time it takes to load', async () => {
    const CHATS = 900;
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sync-io-start-')));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-sync-io-folder-')));
    const store = createMetaStore(home);
    let n = 0;
    const host = () =>
      new Daemon({
        hostId: 'd1',
        metaStore: store,
        sdkBackend: withSessions({
          run: async function* () {
            yield { type: 'result', sessionId: 's' };
          },
        }),
        ...withAvailability(fakeAccountService()),
        emit: () => {},
        recordOnly: () => {},
        logger: pino({ level: 'silent' }),
        now: () => 1_700_000_000_000,
        generateChatId: () => `chat-${++n}`,
      });
    const first = host();
    for (let i = 0; i < CHATS; i++) {
      const chatId = await first.spawner.spawn({ folder });
      new Ledger(
        join(chatDirOf(store, chatId), 'session.json'),
        rootBranchId(chatId),
        () => 1_700_000_000_000,
      ).accept({ localId: 'o', uuid: messageUuid('o'), mode: 'normal', content: 'x' });
    }
    first.shutdown();

    const longestBlock = async (work: () => Promise<unknown>): Promise<number> => {
      let longest = 0;
      let last = performance.now();
      let running = true;
      const watcher = (async () => {
        while (running) {
          await nextTurn();
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
        }
      })();
      last = performance.now();
      await work();
      running = false;
      await watcher;
      return longest;
    };

    // A shutdown trims the live list, so each start is given the list a host with owed work leaves.
    const writeLiveList = (): void =>
      writeFileSync(
        join(home, 'live-chats.json'),
        JSON.stringify({ chats: Array.from({ length: CHATS }, (_, i) => `chat-${i + 1}`) }),
      );
    // Scheduler noise only ever lengthens a block, so the shortest of a few starts is the honest one.
    const measure = async (
      start: (h: ReturnType<typeof host>) => Promise<unknown>,
    ): Promise<{ ms: number; loaded: number }> => {
      let ms = Infinity;
      let loaded = 0;
      for (let attempt = 0; attempt < 5; attempt++) {
        writeLiveList();
        const h = host();
        ms = Math.min(ms, await longestBlock(() => start(h)));
        loaded = h.chatState.list().length;
        h.shutdown();
      }
      return { ms, loaded };
    };
    const { ms: straightMs, loaded: loadedStraight } = await measure(async (h) =>
      h.startup.hydrate({ deferWorkUntilReconciled: true }),
    );
    const { ms: slicedMs, loaded: loadedSliced } = await measure((h) =>
      h.startup.hydrateInSlices({ deferWorkUntilReconciled: true }),
    );

    console.info(
      `start over ${CHATS} loaded chats: longest block ${straightMs.toFixed(0)} ms in one go, ${slicedMs.toFixed(0)} ms in slices`,
    );
    expect(loadedSliced).toBe(CHATS);
    expect(loadedStraight).toBe(CHATS);
    expect(slicedMs).toBeLessThan(straightMs / 3);
  }, 300_000);
});
void realFs;

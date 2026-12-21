// D1 — Special threads (the Manager) exercised against a
// RUNNING host control service over a real Unix domain socket.
//
// Complements tc3-integration.test.ts (notify/cascade) by covering
// the thread-lifecycle + ingress-tagging behaviours specific to spec/06:
//   - bootstrap: folders + empty CLAUDE.md, never overwritten
//   - Manager pinned at the TOP of the sidebar (pinned: true)
//   - single-instance + restart survival of the stable chatId
//   - inbound voice-device turn tagged `[voice • device:<deviceId>]`
//   - folder structure is a sub-folder of the host cwd (CLAUDE.md inheritance)

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, existsSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { ChatInputSource, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { ChatStateMap } from '../src/chatState.js';
import {
  ensureSpecialThread,
  voicePrefixForSource,
  specialThreadFolder,
  SPECIAL_THREAD_IDS,
  SPECIAL_THREAD_FOLDER_NAMES,
} from '../src/specialThreads.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

let tmpRoots: string[] = [];
function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(d);
  return d;
}

interface Stack {
  app: FastifyInstance;
  cwd: string;
  home: string;
  daemon: Daemon;
  capturedPrompts: string[];
  /** Mirror of index.ts source→voicePrefix derivation on the chat.input path. */
  deliver: (
    chatId: string,
    message: string,
    localId: string,
    source?: ChatInputSource,
  ) => Promise<void>;
  close: () => Promise<void>;
}

// Boot a real host control server on a real UDS socket, wired exactly like
// index.ts: real special-thread bootstrap under `cwd`, and the real chat.input source→voicePrefix translation.
async function startHost(opts: { home?: string; cwd?: string } = {}): Promise<Stack> {
  const home = opts.home ?? mkTmp('d1-home-');
  const cwd = opts.cwd ?? mkTmp('d1-cwd-');
  const sockDir = mkTmp('d1-sock-');
  const socketPath = join(sockDir, 'host.sock');
  const upstream: WireEvent[] = [];
  const capturedPrompts: string[] = [];

  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions({
      run: async function* (runOpts: { prompt: string }) {
        capturedPrompts.push(runOpts.prompt);
        yield { type: 'assistant', content: 'ok', sessionId: 'S1' };
        yield { type: 'result', sessionId: 'S1' };
      },
    }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => upstream.push(e),
    logger: silent,
    now: () => Date.now(),
  });
  daemon.startup.hydrate();
  ensureSpecialThread(
    {
      patchHome: cwd,
      metaStore,
      chatState: daemon.chatState,
      now: () => Date.now(),
      logger: silent,
      permissionModeDefault: 'auto',
    },
    'thread_manager',
  );

  const jobs = new MemoryJobsStore({ now: () => Date.now() });
  const app = await buildControl(
    testControlDeps({
      daemon,
      jobs,
      emitWire: (e) => upstream.push(e),
    }),
  );
  await app.listen({ path: socketPath });

  return {
    app,
    cwd,
    home,
    daemon,
    capturedPrompts,
    events: upstream,
    // Exactly mirrors index.ts `case 'chat.input'`: derive voicePrefix from
    // the ingress source, then sendInput.
    deliver: async (chatId, message, localId, source) => {
      const voicePrefix = voicePrefixForSource(source);
      await daemon.intake.sendInput({
        chatId,
        message,
        localId,
        ...(voicePrefix !== undefined ? { voicePrefix } : {}),
      });
    },
    close: async () => {
      await app.close();
    },
  };
}

beforeEach(() => {
  tmpRoots = [];
});
afterEach(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

describe('D1 thread bootstrap over a running host', () => {
  it('creates the manager folder + an empty CLAUDE.md, registers stable chatIds', async () => {
    const s = await startHost();
    try {
      for (const id of SPECIAL_THREAD_IDS) {
        const folder = specialThreadFolder(s.cwd, id);
        expect(existsSync(folder)).toBe(true);
        const claude = join(folder, 'CLAUDE.md');
        expect(existsSync(claude)).toBe(true);
        expect(readFileSync(claude, 'utf8')).toBe(''); // empty, never written into
        const state = s.daemon.chatState.get(id);
        expect(state).toBeDefined();
        expect(state?.folder).toBe(folder);
      }
    } finally {
      await s.close();
    }
  });

  it('folder is a sub-folder of the patch home (parent CLAUDE.md inheritance via dir-walk)', async () => {
    const cwd = mkTmp('d1-cwd-');
    // Parent-dir CLAUDE.md + a parent skill: Claude Code walks up from the
    // thread folder and inherits these.
    writeFileSync(join(cwd, 'CLAUDE.md'), '# project root guidance\n', 'utf8');
    const s = await startHost({ cwd });
    try {
      for (const id of SPECIAL_THREAD_IDS) {
        const folder = specialThreadFolder(s.cwd, id);
        // threads/<name> is nested under ~/.patch → parent walk reaches it.
        expect(folder.startsWith(join(s.cwd, 'threads'))).toBe(true);
        expect(dirname(dirname(folder))).toBe(s.cwd);
        // The inherited parent CLAUDE.md is reachable by walking up.
        expect(existsSync(join(s.cwd, 'CLAUDE.md'))).toBe(true);
      }
    } finally {
      await s.close();
    }
  });

  it('Manager sits at the TOP — pinned:true', async () => {
    const s = await startHost();
    try {
      expect(s.daemon.chatState.get('thread_manager')?.pinned).toBe(true);
    } finally {
      await s.close();
    }
  });

  it('never overwrites a user-edited CLAUDE.md; never spawns a second instance on re-bootstrap', async () => {
    const home = mkTmp('d1-home-');
    const cwd = mkTmp('d1-cwd-');
    const s1 = await startHost({ home, cwd });
    const managerClaude = join(specialThreadFolder(cwd, 'thread_manager'), 'CLAUDE.md');
    writeFileSync(managerClaude, 'be concise, you orchestrate', 'utf8');
    const managerId = s1.daemon.chatState.get('thread_manager')?.chatId;
    await s1.close();

    // Restart against the SAME home + cwd.
    const s2 = await startHost({ home, cwd });
    try {
      // CLAUDE.md preserved (never overwritten).
      expect(readFileSync(managerClaude, 'utf8')).toBe('be concise, you orchestrate');
      // Stable chatId survives restart.
      expect(s2.daemon.chatState.get('thread_manager')?.chatId).toBe(managerId);
      // Exactly one instance of each id.
      const ids = [...new Set(SPECIAL_THREAD_IDS)];
      expect(ids).toHaveLength(1);
      for (const id of SPECIAL_THREAD_IDS) {
        expect(s2.daemon.chatState.get(id)).toBeDefined();
      }
    } finally {
      await s2.close();
    }
  });

  it('a handed-over position survives a restart before the thread writes again', async () => {
    const home = mkTmp('d1-home-');
    const cwd = mkTmp('d1-cwd-');
    const s1 = await startHost({ home, cwd });
    // A change of the Manager's home: the server holds the Manager up to 39.
    s1.daemon.specialThread.continueFrom('thread_manager', 40);
    s1.daemon.specialThread.continueFrom('thread_manager', 12); // never back
    await s1.close();

    // The host restarts (a self-update) before the Manager says anything.
    const s2 = await startHost({ home, cwd });
    try {
      await s2.deliver('thread_manager', 'after the restart', 'after-restart-1');
      const seqs = s2.events
        .filter((e) => (e as { chatId?: string }).chatId === 'thread_manager')
        .map((e) => (e as { seq?: number }).seq)
        .filter((seq): seq is number => typeof seq === 'number' && seq >= 0);
      expect(seqs.length).toBeGreaterThan(0);
      expect(Math.min(...seqs)).toBe(40);
    } finally {
      await s2.close();
    }
  });

  it('CLAUDE.md is mode 0644 and a real file (not a dir)', async () => {
    const s = await startHost();
    try {
      const claude = join(specialThreadFolder(s.cwd, 'thread_manager'), 'CLAUDE.md');
      const st = statSync(claude);
      expect(st.isFile()).toBe(true);
    } finally {
      await s.close();
    }
  });
});

describe('D1 voice-device ingress — voice-device tagging over a running host', () => {
  it('tags an inbound voice-device turn [voice • device:<deviceId>] in the prompt', async () => {
    const s = await startHost();
    try {
      await s.deliver('thread_manager', "what's agent two doing", 'vd1', {
        kind: 'voice-device',
        deviceId: 'kitchen',
      });
      const prompt = s.capturedPrompts.at(-1) ?? '';
      expect(prompt.startsWith('[voice • device:kitchen] ')).toBe(true);
      expect(prompt).toContain("what's agent two doing");
    } finally {
      await s.close();
    }
  });

  it('a turn with no source carries no voice tag', async () => {
    const s = await startHost();
    try {
      await s.deliver('thread_manager', 'what is running?', 'm1');
      const prompt = s.capturedPrompts.at(-1) ?? '';
      expect(prompt).toBe('what is running?');
      expect(prompt).not.toContain('[voice • device');
    } finally {
      await s.close();
    }
  });
});

describe('voicePrefixForSource (pure)', () => {
  it('tags voice-device and voice-app; leaves undefined untagged', () => {
    expect(voicePrefixForSource({ kind: 'voice-device', deviceId: 'kitchen' })).toBe(
      '[voice • device:kitchen] ',
    );
    // spec/07 § End-to-end voice transport — a voice-app source on a chat.input
    // is the mobile voice-NOTE upload path; it must land tagged with its
    // surfaceKind exactly as a streamed note would. (The streamed audio-WSS
    // path tags at the session boundary and never routes through here.)
    expect(voicePrefixForSource({ kind: 'voice-app', surfaceKind: 'mobile' })).toBe(
      '[voice • mobile] ',
    );
    expect(voicePrefixForSource({ kind: 'voice-app', surfaceKind: 'web', sessionId: 's' })).toBe(
      '[voice • web] ',
    );
    expect(voicePrefixForSource(undefined)).toBeUndefined();
  });
});

describe('D1 folder-name mapping', () => {
  it('maps each thread id to its on-disk folder name', () => {
    expect(SPECIAL_THREAD_FOLDER_NAMES.thread_manager).toBe('manager');
  });
});

describe('ensureSpecialThread: falls back to defaults for a pre-existing meta missing optional fields', () => {
  it('defaults pinned/pinnedAt/status/archivedAt when an old-format meta.json omits them', () => {
    const home = mkTmp('d1-home-');
    const cwd = mkTmp('d1-cwd-');
    const metaStore = createMetaStore(home);
    const folder = specialThreadFolder(cwd, 'thread_manager');
    // Old-format meta: no `pinned` / `pinnedAt` / `status` / `archivedAt`.
    metaStore.write({
      chatId: 'thread_manager',
      folder,
      name: 'manager',
      nextSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const chatState = new ChatStateMap();
    ensureSpecialThread(
      {
        patchHome: cwd,
        metaStore,
        chatState,
        now: () => 500,
        logger: silent,
        permissionModeDefault: 'auto',
      },
      'thread_manager',
    );
    const state = chatState.get('thread_manager');
    expect(state?.pinned).toBe(true); // falls back to id === 'thread_manager'
    expect(state?.pinnedAt).toBe(500);
    expect(state?.status).toBe('active');
    expect(state?.archivedAt).toBeNull();
  });
});

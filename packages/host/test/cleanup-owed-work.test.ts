// Clean-up must never remove a chat that owes work, loaded or not. The live list names the chats with work, but a
// chat can be missing from it (start-up logs 'chat with owed work was not on the live list'), so a chat that is not
// loaded is asked the same question the list's full scan asks, without being opened.

import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rootBranchId } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatDirOf, createMetaStore, type MetaStore } from '../src/meta.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;
const FAR_FUTURE = NOW + 365 * 24 * 3_600_000;
const idle: SdkBackend = withSessions({
  run: async function* () {
    yield { type: 'result', sessionId: 'sess-1' };
  },
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-owed-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-owed-folder-')));
  const store = createMetaStore(home);
  let n = 0;
  const host = (metaStore: MetaStore = store) =>
    new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: idle,
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => NOW,
      generateChatId: () => `chat-${++n}`,
      // A transcript that is gone, so a chat with a session id is "lost".
      sessionProbe: { hasSession: () => false } as never,
    });
  /** Two old idle chats, the live list written and empty, then the second one gains an owed ledger that is not on the list. */
  const twoChatsOneOwing = async () => {
    const first = host();
    const quiet = await first.spawner.spawn({ folder });
    const owing = await first.spawner.spawn({ folder });
    for (const id of [quiet, owing]) store.update(id, (m) => ({ ...m, sessionId: `s-${id}` }));
    first.startup.hydrate(); // writes the (empty) live list
    first.shutdown();
    new Ledger(
      join(chatDirOf(store, owing), 'session.json'),
      rootBranchId(owing),
      () => NOW,
    ).accept({ localId: 'owed', uuid: messageUuid('owed'), mode: 'normal', content: 'carry on' });
    const daemon = host();
    daemon.startup.hydrate();
    expect(daemon.chatState.loaded(owing)).toBeUndefined();
    return { daemon, quiet, owing };
  };
  return { store, twoChatsOneOwing };
}

describe('clean-up leaves a chat that owes work, even when the live list misses it', () => {
  it('cleanupOldData removes the old quiet chat and keeps the old one with an owed message', async () => {
    const { store, twoChatsOneOwing } = setup();
    const { daemon, quiet, owing } = await twoChatsOneOwing();

    const { chats } = await daemon.cleanup.cleanupOldData(FAR_FUTURE);

    expect(chats).toEqual([quiet]);
    expect(existsSync(chatDirOf(store, owing))).toBe(true);
    expect(daemon.chatState.loaded(owing)).toBeUndefined();
    daemon.shutdown();
  });

  it('keeps the worktree an old chat with an owed message works in', async () => {
    const { store, twoChatsOneOwing } = setup();
    const { daemon, owing } = await twoChatsOneOwing();
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'patch-owed-repo-')));
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
    git('init', '-q');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
    const tree = join(repo, '.claude', 'worktrees', 'agent-owing');
    git('worktree', 'add', '-q', tree, '--detach');
    store.update(owing, (m) => ({ ...m, folder: tree }));

    const { worktrees } = await daemon.cleanup.cleanupOldData(FAR_FUTURE);

    expect(worktrees.kept).toMatchObject([{ path: tree, reason: 'chat still active' }]);
    expect(existsSync(tree)).toBe(true);
    daemon.shutdown();
  });

  it('cleanStaleChats does the same for a chat whose transcript is gone', async () => {
    const { store, twoChatsOneOwing } = setup();
    const { daemon, quiet, owing } = await twoChatsOneOwing();

    const { removed } = await daemon.cleanup.cleanStaleChats();

    expect(removed).toEqual([quiet]);
    expect(existsSync(chatDirOf(store, owing))).toBe(true);
    daemon.shutdown();
  });
});

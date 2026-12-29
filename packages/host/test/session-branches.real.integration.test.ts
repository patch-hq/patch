// A forked chat's two branches run on sessions of their own, against the REAL `claude` CLI.
// Opt-in — it spends a few cents of Claude tokens (claude-haiku-5-5, tiny prompts):
//
//   PATCH_REAL_CLAUDE=1 pnpm --filter @patch/host exec vitest run test/session-branches.real.integration.test.ts
//
// What it proves that the scripted-claude tests cannot: a fork's first turn really resumes the
// parent's session on a new one, and two messages sent to the two branches at once come back each
// on its own track, from two processes, with the fork's context intact.

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { resetDurableTurnsForTest, type DurableTurnConfig } from '../src/durableTurn.js';
import { createRealSdkBackend } from '../src/sdkBackend.js';
import {
  fakeAccountService,
  withAvailability,
  okCredential,
} from '../src/testingAccountService.js';
import { sideAt } from './forkPointFromLog.js';
import { endRunners } from './helpers/runners.js';
import { readBack } from './helpers/readBack.js';
import { REAL_CLAUDE_SKIP_REASON, realClaudeEnabled } from './helpers/real-claude.js';

/** The `default` account's credential, read here and never printed. */
function token(): string | undefined {
  try {
    const file = join(process.env['HOME'] ?? '', '.patch', 'claude-oauth.json');
    const { accounts } = JSON.parse(readFileSync(file, 'utf8')) as {
      accounts: Array<{ id: string; credential: { accessToken: string } }>;
    };
    return accounts.find((a) => a.id === 'default')?.credential.accessToken;
  } catch {
    return undefined;
  }
}
const tok = realClaudeEnabled() ? token() : undefined;
const real = tok ? it : it.skip;

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const said = (events: WireEvent[], role: 'user' | 'assistant'): string[] =>
  events
    .filter((e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message')
    .filter((e) => e.role === role)
    .map((e) => e.content);

describe(`branches on their own sessions, real claude${realClaudeEnabled() ? '' : ` — SKIPPED, ${REAL_CLAUDE_SKIP_REASON}`}`, () => {
  real(
    'both branches answer at once, each from its own process, each on its own track',
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'sbr-'));
      const folder = realpathSync(mkdtempSync(join(tmpdir(), 'sbrf-')));
      const cfg: DurableTurnConfig = {
        turnsDir: join(home, 'turns'),
        secret: Buffer.from('a test secret'),
        runner: {
          command: process.execPath,
          args: ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts')],
        },
      };
      const events: WireEvent[] = [];
      const daemon = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(home),
        sdkBackend: createRealSdkBackend(),
        ...withAvailability(fakeAccountService({ resolveCredential: okCredential(tok!) })),
        durableTurns: cfg,
        emit: (e) => void events.push(e),
        logger: pino({ level: 'silent' }),
        now: () => Date.now(),
        generateChatId: () => 'chat-1',
      });
      try {
        const chatId = await daemon.spawner.spawn({
          folder,
          model: 'claude-haiku-5-5',
          permissionMode: 'bypassPermissions',
          prompt: 'Remember the codeword PELICAN. Reply with just: ok',
        });
        for (
          let i = 0;
          i < 1200 &&
          !(
            events.some((e) => e.type === 'chat.turn_ended') &&
            daemon.chatState.get(chatId)?.activity === 'idle'
          );
          i++
        )
          await sleep(100);
        const failure = events.find((e) => e.type === 'chat.error');
        if (failure !== undefined)
          throw new Error(`the first turn failed: ${JSON.stringify(failure)}`);
        const user = readBack(daemon, chatId).find(
          (e) => e.type === 'chat.message' && e.role === 'user',
        ) as { seq: number };

        const side = sideAt(daemon, {
          chatId,
          seq: user.seq,
          message: 'What was the codeword? Reply with just the word.',
          localId: 'S1',
        });
        const main = daemon.intake.sendInput({
          chatId,
          message: 'What is 2+2? Reply with just the number.',
          localId: 'M2',
        });
        await Promise.all([side, main]);

        const sideId = daemon.branches
          .graph(chatId)
          .branches.find((b) => b.parentBranchId !== null)!.branchId;
        const mainAnswers = said(readBack(daemon, chatId), 'assistant');
        const sideAnswers = said(readBack(daemon, chatId, { branchId: sideId }), 'assistant');
        expect(mainAnswers).toHaveLength(2);
        expect(mainAnswers[1]).toContain('4');
        expect(sideAnswers.at(-1)).toMatch(/pelican/i);
        expect(said(readBack(daemon, chatId), 'user')).not.toContain(
          'What was the codeword? Reply with just the word.',
        );
        expect(said(readBack(daemon, chatId, { branchId: sideId }), 'user')).not.toContain(
          'What is 2+2? Reply with just the number.',
        );
        const mainSession = daemon.chatState.get(chatId)?.sessionId;
        const sideSession = daemon.branches.sessionOf(chatId, sideId);
        expect(sideSession).toBeDefined();
        expect(sideSession).not.toBe(mainSession);
        expect(readdirSync(cfg.turnsDir).sort()).toEqual([chatId, sideId]);
      } finally {
        await daemon.sessionTurns.closeAll('shutdown');
        await endRunners(cfg.turnsDir);
        resetDurableTurnsForTest();
        const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
        rmSync(home, gone);
        rmSync(folder, gone);
      }
    },
    240_000,
  );
});

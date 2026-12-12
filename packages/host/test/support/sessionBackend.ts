import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SdkBackend } from '../../src/sdkBackend.js';
import { ClaudeSession } from '../../src/providers/claude/ClaudeSession.js';

const FAKE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../fixtures/fake-claude-session.mjs',
);

/**
 * A backend whose chat sessions are the real ones, driven through the real Agent SDK and a runner
 * over a scripted `claude` (fixtures/fake-claude-session.mjs): a message finishes when the file
 * `release-<its first word>` appears in the chat's folder. `opened` records whether each process
 * was started fresh (false) or taken over from a previous host's runner (true).
 */
export function fakeClaudeSessions(opened: boolean[] = []): SdkBackend {
  process.env['CLAUDE_CODE_PATH'] = FAKE;
  return {
    run: () => {
      throw new Error('the session backend runs no one-shot turns');
    },
    openChatSession: (opts) => {
      opened.push(opts.durableTurn?.attach !== undefined);
      return ClaudeSession.start(opts);
    },
  };
}

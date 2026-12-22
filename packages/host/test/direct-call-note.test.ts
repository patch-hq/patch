// spec/07 § Direct calls — a turn spoken on a direct call carries the account's
// note on how to answer aloud; a typed turn, and a spoken one with no call open, do not.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { type HostOptions } from '../src/hostOptions.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOTE = 'Answer in two short spoken sentences.';

function setup(onCall: Set<string>) {
  const home = mkdtempSync(join(tmpdir(), 'patch-callnote-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-callnote-folder-')));
  const sdk = createMockSdkBackend();
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    directCallNote: (chatId) => (onCall.has(chatId) ? NOTE : undefined),
  } satisfies HostOptions);
  return { daemon, sdk, folder };
}

async function say(
  daemon: Daemon,
  sdk: ReturnType<typeof createMockSdkBackend>,
  chatId: string,
  message: string,
  spoken: boolean,
): Promise<string> {
  sdk.enqueue([{ type: 'assistant', content: 'ok', sessionId: 's' }]);
  await daemon.intake.sendInput({
    chatId,
    message,
    localId: `L-${message}`,
    // What a direct call's `chat.input` becomes (chatInputToSendOptions).
    ...(spoken
      ? {
          source: { kind: 'voice-app', surfaceKind: 'desktop' } as const,
          voicePrefix: '[voice • desktop] ',
        }
      : {}),
  });
  await new Promise((r) => setTimeout(r, 30));
  return sdk.lastOptions()!.prompt;
}

describe('the direct call note', () => {
  it('goes on a spoken turn while a direct call is open on the chat, and not otherwise', async () => {
    const onCall = new Set<string>();
    const { daemon, sdk, folder } = setup(onCall);
    const chatId = await daemon.spawner.spawn({ folder });

    expect(await say(daemon, sdk, chatId, 'spoken, no call', true)).not.toContain(NOTE);

    onCall.add(chatId);
    const prompt = await say(daemon, sdk, chatId, 'what disc is this', true);
    expect(prompt).toMatch(/^\[Note: Direct call\]/);
    expect(prompt).toContain(NOTE);
    expect(prompt).toContain('[voice • desktop] what disc is this');

    expect(await say(daemon, sdk, chatId, 'typed while on the call', false)).not.toContain(NOTE);
  });
});

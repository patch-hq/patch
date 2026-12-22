import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { CodexSessions } from '../src/codexSessions.js';
import { CodexBackend } from '../src/codexBackend.js';
import { FakeAppServer, until } from './helpers/fakeAppServer.js';
import { setLiveRunPermissionMode } from '../src/providers/claude/permissions.js';

// A mode chosen while a Codex turn is running applies from the next turn, except
// that a turn sitting in plan moves at once ("Approve & resume bypass"): the host
// then answers Codex's approval requests itself.
async function runWithApproval(
  switchTo: 'bypassPermissions' | undefined,
  startMode: 'default' | 'plan' = 'default',
) {
  const root = mkdtempSync(join(tmpdir(), 'patch-codex-live-mode-'));
  const server = new FakeAppServer();
  server.thread = 'thread1';
  server.replies['thread/start'] = () => ({ thread: { id: 'thread1', path: '/p' } });
  const asked: any[] = [];
  const accounts: any = {
    clientFor: async (id: string) => ({ accountId: id }),
    processClient: async () => server,
    releaseClient: async (c: FakeAppServer) => c.close(),
  };
  const run = (async () => {
    for await (const _ of new CodexBackend(accounts, new CodexSessions(root)).run({
      prompt: 'work',
      cwd: root,
      chatId: 'c',
      model: 'gpt',
      permissionMode: startMode,
      oauthAccessToken: '',
      accountId: 'a',
      abortController: new AbortController(),
      onPermissionRequest: async (r: any) => {
        asked.push(r);
        return { approve: false };
      },
    } as any)) {
      void _; // drain
    }
  })();
  await until(() => server.turn !== undefined, 'the turn');
  if (switchTo) await setLiveRunPermissionMode('c', switchTo);
  server.ask(7);
  await until(() => server.responded.length > 0, 'the approval answered');
  server.finish();
  await run;
  rmSync(root, { recursive: true, force: true });
  return { responses: server.responded, asked };
}

describe('Codex live permission mode', () => {
  it('keeps asking when a default-mode turn is switched to bypass mid-turn', async () => {
    const { asked } = await runWithApproval('bypassPermissions');
    expect(asked).toHaveLength(1);
  });

  it('approves without asking once a plan-mode turn is switched to bypass', async () => {
    const { responses, asked } = await runWithApproval('bypassPermissions', 'plan');
    expect(asked).toHaveLength(0);
    expect(responses).toEqual([{ id: 7, result: { decision: 'accept' } }]);
  });

  it('still asks when the mode was not changed', async () => {
    const { asked } = await runWithApproval(undefined);
    expect(asked).toHaveLength(1);
  });
});

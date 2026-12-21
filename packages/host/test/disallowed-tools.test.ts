// principles.md § Tool ownership: the host must REMOVE inert native Claude
// Code tools from the model's context. The `Cron*` family is dead in the
// host's SDK runtime (no resident process to fire an in-session cron) and is a
// trap if left visible — the model would "schedule" a reminder that never fires.
// Patch owns durable scheduling via patch_wake_me / patch_job_*, and subagents
// via patch_agent; native Agent/Task are removed.
//
// Inspects the actual options passed to the SDK query() (same mock seam as
// sdk-apikey-strip / no-system-prompt-injection).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const queryCalls: Array<{ prompt: unknown; options: Record<string, unknown> }> = [];

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query(args: { prompt: unknown; options: Record<string, unknown> }) {
    queryCalls.push(args);
    return (async function* () {
      yield { type: 'result', subtype: 'success' };
    })();
  },
}));

describe('host disallows inert native tools (principles § Tool ownership)', () => {
  beforeEach(() => {
    queryCalls.length = 0;
  });
  afterEach(() => {
    queryCalls.length = 0;
  });

  it('passes the inert native tools and native subagent tools as disallowedTools to query()', async () => {
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const backend = createRealSdkBackend();
    const ac = new AbortController();
    const drained: unknown[] = [];
    for await (const msg of backend.run({
      prompt: 'hello',
      cwd: '/tmp',
      abortController: ac,
      oauthAccessToken: 'tok',
    })) {
      drained.push(msg);
    }
    expect(drained.length).toBeGreaterThan(0);
    expect(queryCalls).toHaveLength(1);

    const disallowed = queryCalls[0]!.options.disallowedTools as string[];
    expect(Array.isArray(disallowed)).toBe(true);
    for (const t of [
      'Workflow',
      'Agent',
      'Task',
      'CronCreate',
      'CronList',
      'CronDelete',
      'SendMessage',
      'ListAgents',
      'ScheduleWakeup',
      'Monitor',
      'TaskStop',
      'PushNotification',
    ]) {
      expect(disallowed).toContain(t);
    }
    // Sanity: we did NOT nuke the coding loop, or Bash wholesale.
    expect(disallowed).not.toContain('Edit');
    expect(disallowed).not.toContain('Bash');
  });

  it('merges per-chat disabledTools into disallowedTools (todo: turn tools on/off)', async () => {
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const backend = createRealSdkBackend();
    const ac = new AbortController();
    for await (const _msg of backend.run({
      prompt: 'hello',
      cwd: '/tmp',
      abortController: ac,
      oauthAccessToken: 'tok',
      disabledTools: ['Bash', 'mcp__patch__patch_spawn'],
    })) {
      void _msg;
    }
    const disallowed = queryCalls[0]!.options.disallowedTools as string[];
    // The user's OFF tools are added ON TOP of the always-inert Cron family.
    expect(disallowed).toContain('Bash');
    expect(disallowed).toContain('mcp__patch__patch_spawn');
    expect(disallowed).toContain('CronCreate');
  });

  it('leaves disallowedTools untouched when no disabledTools are set', async () => {
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const backend = createRealSdkBackend();
    const ac = new AbortController();
    for await (const _msg of backend.run({
      prompt: 'hello',
      cwd: '/tmp',
      abortController: ac,
      oauthAccessToken: 'tok',
    })) {
      void _msg;
    }
    const disallowed = queryCalls[0]!.options.disallowedTools as string[];
    expect(disallowed).not.toContain('Bash');
    expect(disallowed).toEqual([
      'Agent',
      'Task',
      'Workflow',
      'CronCreate',
      'CronList',
      'CronDelete',
      'SendMessage',
      'ListAgents',
      'ScheduleWakeup',
      'Monitor',
      'TaskStop',
      'PushNotification',
    ]);
  });
});

describe('host refuses a Bash command that detaches, in favour of patch_watch', () => {
  beforeEach(() => {
    queryCalls.length = 0;
  });
  afterEach(() => {
    queryCalls.length = 0;
  });

  /** The PreToolUse hook the host gives the SDK for Bash, as a chat in bypassPermissions runs it. */
  async function bashHook(): Promise<(input: unknown) => Promise<Record<string, unknown>>> {
    const { createRealSdkBackend } = await import('../src/sdkBackend.js');
    const backend = createRealSdkBackend();
    for await (const _msg of backend.run({
      prompt: 'hello',
      cwd: '/tmp',
      abortController: new AbortController(),
      oauthAccessToken: 'tok',
      permissionMode: 'bypassPermissions',
    })) {
      void _msg;
    }
    const hooks = queryCalls[0]!.options['hooks'] as {
      PreToolUse: Array<{ matcher?: string; hooks: Array<(input: unknown) => Promise<never>> }>;
    };
    const bash = hooks.PreToolUse.find(
      (m) => m.matcher !== undefined && new RegExp(m.matcher).test('Bash'),
    );
    expect(bash).toBeDefined();
    return (input) => bash!.hooks[0]!(input);
  }

  it.each([
    'nohup aws sso login --use-device-code &',
    'setsid sleep 100',
    'sleep 5 & disown',
    'cd /repo && nohup heavy pnpm test > /tmp/t.log 2>&1 &',
    '(heavy sh /tmp/chain.sh > /dev/null 2>&1 &); echo queued',
    'echo start\nnohup ./serve &',
  ])('refuses %s, pointing at patch_watch', async (command) => {
    const result = await (await bashHook())({ tool_name: 'Bash', tool_input: { command } });
    expect(result).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringMatching(/patch_watch/),
      },
    });
  });

  it.each([
    'echo a && echo b',
    'a & b; wait',
    'sleep 100 &',
    'echo "setsidx"',
    'cat x >&2',
    'grep -rn nohup scripts/',
    'echo $(date)',
  ])('lets %s run', async (command) => {
    expect(await (await bashHook())({ tool_name: 'Bash', tool_input: { command } })).toEqual({});
  });
});

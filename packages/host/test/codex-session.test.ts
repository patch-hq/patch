// CodexSession over a scripted app-server (helpers/fakeAppServer.ts): what it sends
// for each kind of message, what it tells the chat as app-server speaks, and what
// it does when app-server says no.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexSession, type CodexSessionDeps } from '../src/codexSession.js';
import { CodexTurnError } from '../src/codexTranslate.js';
import type { SessionEvent, SessionMessage } from '../src/providers/session.js';
import { FakeAppServer, until } from './helpers/fakeAppServer.js';

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'patch-codex-session-'));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const message = (
  id: string,
  content = id,
  mode: SessionMessage['mode'] = 'normal',
): SessionMessage => ({
  localId: id,
  uuid: id,
  mode,
  content,
});

function open(over: Partial<CodexSessionDeps> = {}) {
  const server = new FakeAppServer();
  const events: SessionEvent[] = [];
  const exhausted = vi.fn();
  const session = new CodexSession({
    client: server as never,
    durable: undefined,
    recovered: undefined,
    skillFolder: cwd,
    threadId: 'th',
    chatId: undefined,
    cwd,
    model: 'gpt-5',
    outputSchema: undefined,
    permissionMode: 'default',
    onPermissionRequest: undefined,
    release: () => server.close(),
    accountExhausted: exhausted,
    ...over,
  });
  session.onEvent((e) => events.push(e));
  const kinds = (): string[] =>
    events.map((e) =>
      e.type === 'started' || e.type === 'completed' || e.type === 'cancelled'
        ? `${e.type}:${e.uuid}`
        : e.type,
    );
  const outputs = (): Array<{ type: string; content?: string; sessionId?: string }> =>
    events.flatMap((e) =>
      e.type === 'output' ? (e.output as { envelopes: Array<{ type: string }> }).envelopes : [],
    );
  return { server, session, events, exhausted, kinds, outputs };
}

describe('CodexSession messages', () => {
  it('declares what it takes: a steer joins the running turn, and nothing waits behind it inside app-server', () => {
    expect(open().session.takes).toEqual({ steer: true, afterTurn: false });
  });

  it('starts a turn for a message sent while idle, with the chat settings the turn runs under', async () => {
    const { server, session, kinds, outputs } = open();
    session.send(message('m1', 'hello'));
    await until(() => kinds().includes('started:m1'), 'm1 started');
    const [start] = server.callsTo('turn/start');
    expect(start).toMatchObject({
      threadId: 'th',
      clientUserMessageId: 'm1',
      model: 'gpt-5',
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'workspaceWrite' },
    });
    expect(start!['input'].at(-1)).toEqual({ type: 'text', text: 'hello', text_elements: [] });
    expect(kinds()).toEqual(['busy', 'started:m1', 'output']);
    expect(outputs()).toEqual([{ type: 'system', sessionId: 'codex-th' }]);
    expect(session.sessionId).toBe('codex-th');
  });

  it('is idle once the turn completes with nothing left to give app-server, and not before', async () => {
    const { server, session, kinds, outputs } = open();
    session.send(message('m1'));
    await until(() => kinds().includes('started:m1'), 'm1 started');
    server.say('done');
    expect(kinds()).not.toContain('idle');
    server.finish();
    expect(kinds()).toEqual([
      'busy',
      'started:m1',
      'output',
      'output',
      'output',
      'completed:m1',
      'idle',
    ]);
    expect(outputs().map((o) => o.type)).toEqual(['system', 'assistant', 'result']);
    expect(outputs().at(-1)).toEqual({ type: 'result', sessionId: 'codex-th' });
  });

  it('steers a burst of three into the one turn, in order, and is idle once', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    session.send(message('b'));
    session.send(message('c'));
    await until(() => server.callsTo('turn/steer').length === 2, 'both steers');
    expect(server.callsTo('turn/start')).toHaveLength(1);
    expect(
      server.callsTo('turn/steer').map((p) => [p['expectedTurnId'], p['clientUserMessageId']]),
    ).toEqual([
      ['t1', 'b'],
      ['t1', 'c'],
    ]);
    // A steered message is taken as app-server accepts it; its item comes later and changes nothing.
    await until(() => kinds().includes('started:c'), 'c started');
    server.takeSteered();
    server.finish();
    expect(kinds().filter((k) => k.startsWith('started'))).toEqual([
      'started:a',
      'started:b',
      'started:c',
    ]);
    expect(kinds().filter((k) => k.startsWith('completed'))).toEqual([
      'completed:a',
      'completed:b',
      'completed:c',
    ]);
    expect(kinds().filter((k) => k === 'idle')).toHaveLength(1);
  });

  it('runs a message the turn just ended under as a turn of its own, the end being the one app-server reported', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    server.onRequest = (method) => {
      if (method === 'turn/steer') server.finish();
    };
    session.send(message('b'));
    await until(() => kinds().includes('started:b'), 'b started in a turn of its own');
    expect(server.callsTo('turn/steer').map((p) => p['clientUserMessageId'])).toEqual(['b']);
    expect(server.callsTo('turn/start').map((p) => p['clientUserMessageId'])).toEqual(['a', 'b']);
    expect(kinds()).not.toContain('failed');
    expect(kinds().filter((k) => k === 'idle')).toHaveLength(0);
    server.finish();
    expect(kinds().filter((k) => k === 'idle')).toHaveLength(1);
  });

  it('fails when app-server refuses a steer for a turn that is still running', async () => {
    const { server, session, events } = open();
    session.send(message('a'));
    await until(() => server.turn !== undefined, 'the turn');
    server.refuse['turn/steer'] = 'ChatGPT RPC -32600: cannot steer a review turn';
    session.send(message('b'));
    await until(() => events.some((e) => e.type === 'failed'), 'a failure');
    const failed = events.find((e) => e.type === 'failed');
    expect(failed).toMatchObject({
      failure: { error: { message: expect.stringContaining('cannot steer') } },
    });
  });

  it('withdraws a message that has not been given to app-server, and not one it has been asked to take', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    session.send(message('b'));
    expect(await session.cancel('b')).toBe(true);
    expect(await session.cancel('a')).toBe(false);
    await until(() => kinds().includes('started:a'), 'a started');
    expect(server.callsTo('turn/steer')).toEqual([]);
  });

  it('send-now interrupts the turn, waits for it to complete, then starts the message in a turn of its own', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    session.send(message('b', 'now', 'now'));
    await until(() => kinds().includes('started:b'), 'b started');
    expect(server.calls.map((c) => c.method)).toEqual([
      'turn/start',
      'turn/interrupt',
      'turn/start',
    ]);
    expect(server.callsTo('turn/interrupt')).toEqual([{ threadId: 'th', turnId: 't1' }]);
    expect(kinds().indexOf('completed:a')).toBeLessThan(kinds().indexOf('started:b'));
    expect(server.callsTo('turn/steer')).toEqual([]);
  });

  it('send-now sent before the turn has a name interrupts it the moment it does', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    session.send(message('b', 'now', 'now'));
    await until(() => kinds().includes('started:b'), 'b started');
    expect(server.calls.map((c) => c.method)).toEqual([
      'turn/start',
      'turn/interrupt',
      'turn/start',
    ]);
  });

  it('stop interrupts the turn, resolves once idle, and starts nothing after', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    await session.stop();
    expect(kinds().slice(-2)).toEqual(['completed:a', 'idle']);
    expect(server.calls.map((c) => c.method)).toEqual(['turn/start', 'turn/interrupt']);
  });

  it('stop leaves a message whose steer the turn ended under withdrawn, not started again', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    session.send(message('b'));
    const stopped = session.stop();
    server.finish('interrupted');
    await stopped;
    expect(kinds()).toContain('cancelled:b');
    expect(server.callsTo('turn/start')).toHaveLength(1);
    expect(kinds().at(-1)).toBe('idle');
  });

  it('stop on an idle session resolves at once', async () => {
    const { server, session } = open();
    await session.stop();
    expect(server.calls).toEqual([]);
  });
});

describe('CodexSession settings', () => {
  it('runs the next turn under the model and permission mode the chat has since chosen', async () => {
    const { server, session, kinds } = open();
    await session.settings({ model: 'openai/gpt-5.1', permissionMode: 'bypassPermissions' });
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    expect(server.callsTo('turn/start')[0]).toMatchObject({
      model: 'gpt-5.1',
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
    });
    expect(server.calls).toHaveLength(1);
  });

  it('refuses to move a running chat onto a model endpoint, which is a provider of the thread', async () => {
    const { session } = open();
    await expect(session.settings({ model: 'openai/endpoint/ollama/qwen3:8b' })).rejects.toThrow(
      /model endpoint/,
    );
  });
});

describe('CodexSession failures', () => {
  it('reports a turn that failed on a limit with what it had started, and that the account has no credit', async () => {
    const { server, session, events, exhausted } = open();
    session.send(message('a'));
    await until(() => server.turn !== undefined, 'the turn');
    await until(() => events.some((e) => e.type === 'started'), 'a started');
    server.finish('failed', {
      message: 'You have hit your usage limit',
      codexErrorInfo: 'usageLimitExceeded',
    });
    const failed = events.find((e) => e.type === 'failed');
    const error = (failed as unknown as { failure: { error: CodexTurnError } }).failure.error;
    expect(error).toBeInstanceOf(CodexTurnError);
    expect(error.retrySafe).toBe(true);
    expect(error.limit).toMatchObject({ kind: 'usage_limit_exceeded' });
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(events.map((e) => e.type)).not.toContain('idle');
  });

  it('says a turn that ran a tool is not safe to run again elsewhere', async () => {
    const { server, session, events } = open();
    session.send(message('a'));
    await until(() => events.some((e) => e.type === 'started'), 'a started');
    server.tool();
    server.finish('failed', { message: 'broke' });
    const failed = events.find((e) => e.type === 'failed') as unknown as {
      failure: { error: CodexTurnError };
    };
    expect(failed.failure.error.retrySafe).toBe(false);
  });

  it('tells the chat once when app-server reports an error and then the failed turn', async () => {
    const { server, session, events, exhausted } = open();
    session.send(message('a'));
    await until(() => events.some((e) => e.type === 'started'), 'a started');
    server.emit('error', { error: { message: 'retrying' }, willRetry: true });
    expect(events.map((e) => e.type)).not.toContain('failed');
    const limit = { message: 'out', codexErrorInfo: 'usageLimitExceeded' };
    server.emit('error', { error: limit, willRetry: false });
    server.finish('failed', limit);
    expect(events.filter((e) => e.type === 'failed')).toHaveLength(1);
    expect(exhausted).toHaveBeenCalledTimes(1);
  });

  it('fails when app-server turns down a turn it was asked to start', async () => {
    const { server, session, events } = open();
    server.refuse['turn/start'] = 'ChatGPT RPC -32600: no';
    session.send(message('a'));
    await until(() => events.some((e) => e.type === 'failed'), 'a failure');
    expect(events.find((e) => e.type === 'failed')).toBeDefined();
  });

  it('exits when the process goes, and refuses a message after', async () => {
    const { server, session, events } = open();
    server.fail('ChatGPT process exited (SIGKILL)');
    expect(events.at(-1)).toEqual({ type: 'exited', code: null, signal: null });
    expect(() => session.send(message('a'))).toThrow(/not running/);
  });

  it('closing releases app-server', async () => {
    const { server, session } = open();
    session.close();
    expect(server.closed).toBe(true);
  });
});

describe('CodexSession approvals', () => {
  it('asks the person and answers app-server with the decision', async () => {
    const asked: unknown[] = [];
    const { server, session, kinds } = open({
      onPermissionRequest: async (req) => {
        asked.push(req.tool);
        return { approve: true };
      },
    });
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    server.ask(7);
    server.ask(8, 'item/fileChange/requestApproval');
    await until(() => server.responded.length === 2, 'both answered');
    expect(asked).toEqual(['Bash', 'Edit']);
    expect(server.responded).toEqual([
      { id: 7, result: { decision: 'accept' } },
      { id: 8, result: { decision: 'accept' } },
    ]);
  });

  it('says what would change and whose reason it is, and nothing of app-server’s own', async () => {
    const asked: unknown[] = [];
    const { server, session, kinds } = open({
      onPermissionRequest: async (req) => {
        asked.push(req);
        return { approve: true };
      },
    });
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    const started = [{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff: '-x\n+y' }];
    const updated = [{ path: 'b.ts', kind: { type: 'add' }, diff: 'z' }];
    const file = 'item/fileChange/requestApproval';
    const ids = { threadId: 'th', turnId: 't', startedAtMs: 1, command: undefined };
    server.emit('item/started', { item: { type: 'fileChange', id: 'f1', changes: started } });
    server.ask(1, file, { ...ids, itemId: 'f1', reason: 'It is safe', grantRoot: '/w' });
    server.emit('item/fileChange/patchUpdated', { itemId: 'f1', changes: updated });
    server.ask(2, file, { ...ids, itemId: 'f1', reason: null, grantRoot: null });
    server.ask(3, file, { ...ids, itemId: 'other' });
    server.ask(4, undefined, {
      ...ids,
      itemId: 'c1',
      kind: 'command',
      command: 'curl x',
      cwd: '/w',
      reason: null,
      commandActions: [{ type: 'unknown', command: 'curl x' }],
      networkApprovalContext: { host: 'x', protocol: 'https' },
    });
    await until(() => server.responded.length === 4, 'all answered');
    expect(asked).toEqual([
      {
        tool: 'Edit',
        args: { changes: started, grantRoot: '/w' },
        description: 'It is safe',
        agentWords: true,
        fileChanges: true,
        callId: '1',
      },
      { tool: 'Edit', args: { changes: updated }, fileChanges: true, callId: '2' },
      { tool: 'Edit', args: { changes: 'Codex did not say what it would change' }, callId: '3' },
      {
        tool: 'Bash',
        args: {
          command: 'curl x',
          cwd: '/w',
          networkApprovalContext: { host: 'x', protocol: 'https' },
        },
        description: 'curl x',
        callId: '4',
      },
    ]);
  });

  it('answers without asking once the chat is on bypass', async () => {
    const onPermissionRequest = vi.fn();
    const { server, session, kinds } = open({ onPermissionRequest });
    await session.settings({ permissionMode: 'bypassPermissions' });
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    server.ask(7);
    await until(() => server.responded.length === 1, 'answered');
    expect(onPermissionRequest).not.toHaveBeenCalled();
    expect(server.responded).toEqual([{ id: 7, result: { decision: 'accept' } }]);
  });

  it('declines its own change when the person put another in its place', async () => {
    const { server, session, kinds } = open({
      onPermissionRequest: async () => ({ approve: true, updatedInput: { new_string: 'mine' } }),
    });
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    server.ask(8, 'item/fileChange/requestApproval', { itemId: 'f1' });
    await until(() => server.responded.length === 1, 'answered');
    expect(server.responded).toEqual([{ id: 8, result: { decision: 'decline' } }]);
  });

  it('refuses a request it does not know', async () => {
    const { server, session, kinds } = open();
    session.send(message('a'));
    await until(() => kinds().includes('started:a'), 'a started');
    server.emit('item/unheard/request', {}, { id: 9 });
    await until(() => server.responded.length === 1, 'answered');
    expect(server.responded[0]).toEqual({
      id: 9,
      error: 'Unsupported Codex request: item/unheard/request',
    });
  });
});

describe('CodexSession after a host restart', () => {
  function reattached(handledUpTo: number, answered: number[]) {
    const consumed: Array<[number, boolean]> = [];
    const durable = {
      attaching: true,
      handledBefore: handledUpTo,
      noteConsumed: (offset: number, persist = true) => consumed.push([offset, persist]),
      noteSettled: vi.fn(),
      outputBytes: () => 42,
      exitOf: () => ({ code: 0, signal: null }),
    };
    return {
      consumed,
      durable,
      ...open({
        durable: durable as never,
        recovered: { answered: new Set(answered), given: new Set(), maxRequestId: 0 },
        onPermissionRequest: async () => ({ approve: true }),
      }),
    };
  }

  it('rebuilds what the turn has taken from what was handled and says nothing of it again', async () => {
    const { server, kinds, outputs, consumed } = reattached(100, []);
    server.turn = 't1';
    server.emit('turn/started', { turn: { id: 't1' } }, { offset: 10 });
    server.emit(
      'item/started',
      { item: { type: 'userMessage', id: 'u', clientId: 'a' } },
      { offset: 20 },
    );
    server.emit(
      'item/completed',
      { item: { type: 'agentMessage', id: 'x', text: 'handled' } },
      { offset: 30 },
    );
    server.emit('item/agentMessage/delta', { delta: 'h' }, { offset: 40 });
    server.emit(
      'item/completed',
      { item: { type: 'agentMessage', id: 'y', text: 'new' } },
      { offset: 150 },
    );
    server.emit('turn/completed', { turn: { id: 't1', status: 'completed' } }, { offset: 160 });
    expect(kinds()).toEqual(['busy', 'started:a', 'output', 'output', 'completed:a', 'idle']);
    expect(outputs().map((o) => o.content ?? o.type)).toEqual(['new', 'result']);
    expect(consumed).toEqual([
      [10, true],
      [20, true],
      [30, true],
      [40, false],
      [150, true],
      [160, true],
    ]);
  });

  it('does not say idle for a turn the previous host had already seen end', async () => {
    const { server, kinds } = reattached(100, []);
    server.emit('turn/started', { turn: { id: 't1' } }, { offset: 10 });
    server.emit('turn/completed', { turn: { id: 't1', status: 'completed' } }, { offset: 20 });
    expect(kinds()).toEqual(['busy']);
  });

  it('asks again only the requests the previous host had not answered', async () => {
    const { server, session } = reattached(100, [7]);
    server.emit('turn/started', { turn: { id: 't1' } }, { offset: 10 });
    server.ask(7);
    server.emit('item/commandExecution/requestApproval', { command: 'ls' }, { id: 7, offset: 20 });
    server.emit('item/commandExecution/requestApproval', { command: 'ls' }, { id: 8, offset: 30 });
    await until(() => server.responded.length === 2, 'answers');
    expect(server.responded.map((r) => r.id)).toEqual([7, 8]);
    void session;
  });

  it('keeps the output size and the settled point with the runner', () => {
    const { session, durable } = reattached(0, []);
    expect(session.outputBytes()).toBe(42);
    session.markSettled();
    expect(durable.noteSettled).toHaveBeenCalledTimes(1);
  });
});

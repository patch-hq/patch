import { describe, expect, it } from 'vitest';
import { decode, type ChatMessageEvent, type SystemLine } from '../../src/index.js';
import { lineOf, triggerLineOf } from '../../src/rows/index.js';

const msg = (over: Partial<ChatMessageEvent> & Pick<ChatMessageEvent, 'role' | 'content'>) =>
  ({ type: 'chat.message', chatId: 'c', seq: 1, ...over }) as ChatMessageEvent;

const system = (content: string, over: Partial<ChatMessageEvent> = {}) =>
  msg({ role: 'system', content, ...over });
const machine = (content: string, over: Partial<ChatMessageEvent> = {}) =>
  msg({ role: 'user', content, origin: 'machine', ...over });

/** Every way a record can say what it is, and the one line it becomes. */
const CASES: [name: string, event: ChatMessageEvent, line: SystemLine | null][] = [
  [
    'a typed line wins over every legacy field',
    system('x', { line: { type: 'session_gone' }, error: true }),
    { type: 'session_gone' },
  ],
  [
    'a stored goal_outcome line becomes the goal line',
    system('x', {
      line: { type: 'goal_outcome', outcome: 'impossible', reason: ' no access ' },
    } as unknown as Partial<ChatMessageEvent>),
    {
      type: 'goal',
      kind: 'impossible',
      index: 0,
      title: '',
      done: 0,
      total: 0,
      reason: 'no access',
    },
  ],
  ['a person’s message', msg({ role: 'user', content: 'hi' }), null],
  ['an agent reply', msg({ role: 'assistant', content: 'hi' }), null],
  [
    'a side thread’s send-back stays a card',
    system('From a: b', { branchSendBack: { fromBranchId: 'b', fromBranchName: 'a' } }),
    null,
  ],
  [
    'permission mode change',
    system('x', { permissionModeChange: 'plan', permissionModeChangeAutomatic: true }),
    { type: 'approval_mode', mode: 'plan', automatic: true },
  ],
  [
    'compaction',
    system('x', { compaction: { trigger: 'auto', preTokens: 5 } }),
    { type: 'compaction', trigger: 'auto', preTokens: 5 },
  ],
  [
    'host offline',
    system('', { hostOffline: { hostName: 'Mac', from: 1, to: 2 } }),
    { type: 'host_offline', hostName: 'Mac', from: 1, to: 2 },
  ],
  [
    'account switch',
    system('x', { accountSwitch: { from: 'a', to: 'b' } }),
    { type: 'account_switch', from: 'a', to: 'b' },
  ],
  ['session gone', system('x', { sessionGone: true }), { type: 'session_gone' }],
  [
    'linked chat',
    system('x', { handoffLink: { chatId: 'n' } }),
    { type: 'linked_chat', chatId: 'n' },
  ],
  [
    'provider switch',
    system('x', { sessionChange: { harness: 'codex', model: 'm', seededMessages: 4 } }),
    { type: 'provider_switch', harness: 'codex', model: 'm', seededMessages: 4 },
  ],
  ['call summary', system('[call] 4 min call · 3p'), { type: 'call', text: '4 min call · 3p' }],
  [
    'call reply',
    system('[call] [reply from T; chat abc] done'),
    { type: 'call_reply', chatId: 'abc', title: 'T', text: 'done', failed: false },
  ],
  [
    'background task',
    system('Background command "npm test" failed with exit code 2'),
    {
      type: 'background_task',
      task: 'command',
      description: 'npm test',
      status: 'failed',
      exitCode: 2,
    },
  ],
  [
    'goal met',
    system('[goal: met]\nall green'),
    { type: 'goal', kind: 'met', index: 0, title: '', done: 0, total: 0, reason: 'all green' },
  ],
  [
    'goal impossible',
    system('[goal: impossible]\nno access'),
    {
      type: 'goal',
      kind: 'impossible',
      index: 0,
      title: '',
      done: 0,
      total: 0,
      reason: 'no access',
    },
  ],
  [
    'goal appeal',
    system('[goal appeal: rejected]\nnope'),
    { type: 'goal_appeal', result: 'rejected', reason: 'nope' },
  ],
  [
    'plain system text',
    system('Cleared · new session'),
    { type: 'notice', text: 'Cleared · new session' },
  ],
  [
    'the old "was offline" text keeps its words',
    system('Mac was offline 16:41 to 17:02'),
    { type: 'notice', text: 'Mac was offline 16:41 to 17:02' },
  ],
  [
    'hook resubmit',
    machine('lint failed', { hookTrigger: { hooks: [{ hookId: 'h', hookName: 'lint' }] } }),
    { type: 'trigger', source: 'hook', detail: 'lint', body: 'lint failed' },
  ],
  [
    'goal resubmit',
    machine('keep going', { goalTrigger: { reason: 'tests fail' } }),
    { type: 'trigger', source: 'goal', detail: 'tests fail', body: 'keep going' },
  ],
  [
    'goal nudge with its step',
    machine('keep going', { goalTrigger: { kind: 'continue', reason: 'tests fail' } }),
    { type: 'trigger', source: 'goal', detail: 'tests fail', step: 'continue', body: 'keep going' },
  ],
  [
    'goal line',
    system('Do it', {
      line: {
        type: 'goal',
        kind: 'started',
        index: 0,
        title: 'Ship it',
        done: 0,
        total: 1,
        told: 'Do it',
      },
    }),
    { type: 'goal', kind: 'started', index: 0, title: 'Ship it', done: 0, total: 1, told: 'Do it' },
  ],
  [
    'wake',
    machine('[wake] check the deploy\nmore'),
    {
      type: 'trigger',
      source: 'wake',
      detail: 'check the deploy',
      body: '[wake] check the deploy\nmore',
    },
  ],
  [
    'watch',
    machine('[watch] build done'),
    { type: 'trigger', source: 'watch', detail: 'build done', body: '[watch] build done' },
  ],
  [
    'todo',
    machine('[todo] next'),
    { type: 'trigger', source: 'todo', detail: 'next', body: '[todo] next' },
  ],
  [
    'finished chats',
    machine('2 chats finished in the last 30 min.'),
    {
      type: 'trigger',
      source: 'finished_chats',
      detail: '2 chats finished in the last 30 min.',
      body: '2 chats finished in the last 30 min.',
    },
  ],
  [
    'other machine turn',
    machine('do it'),
    { type: 'trigger', source: 'automated', detail: 'do it', body: 'do it' },
  ],
  [
    'job fire',
    msg({ role: 'user', content: 'run the report', jobTrigger: true }),
    { type: 'trigger', source: 'job', detail: 'run the report', body: 'run the report' },
  ],
  [
    'agent return',
    msg({ role: 'user', content: '[from Scout; agent a1] found it' }),
    { type: 'agent_returned', title: 'Scout', id: 'a1', reply: 'found it' },
  ],
  [
    'raw task notification',
    msg({
      role: 'user',
      content:
        '<task-notification><summary>Background command "x" completed</summary></task-notification>',
    }),
    {
      type: 'background_task',
      task: 'command',
      description: 'x',
      status: 'completed',
      exitCode: null,
    },
  ],
];

describe('lineOf', () => {
  it.each(CASES)('%s', (_name, event, line) => {
    expect(lineOf(event)).toEqual(line);
  });

  describe('triggerLineOf', () => {
    it('names a job by what its sender stamped, with the request it carried', () => {
      const event = { payload: { n: 1 } };
      expect(triggerLineOf({ job: { name: 'Nightly', event } }, 'go')).toEqual({
        type: 'trigger',
        source: 'job',
        detail: 'Nightly',
        event,
        body: 'go',
      });
    });

    it('is nothing for a job fire that says nothing of itself, and for no trigger at all', () => {
      expect(triggerLineOf({ job: {} }, 'go')).toBeUndefined();
      expect(triggerLineOf({}, 'go')).toBeUndefined();
    });

    it('names a hook by its hooks and a goal by its reason and step', () => {
      const hooks = [{ hookId: 'h1', hookName: 'lint' }];
      expect(triggerLineOf({ hookTrigger: { hooks } }, 'b')).toMatchObject({
        source: 'hook',
        detail: 'lint',
      });
      expect(triggerLineOf({ goalTrigger: { reason: 'r', kind: 'question' } }, 'b')).toMatchObject({
        source: 'goal',
        detail: 'r',
        step: 'question',
      });
    });
  });

  it.each([
    ['a typed recovery record', system('x', { recovery: { kind: 'interrupted' } })],
    ['the interruption as text', system('Turn interrupted by restart')],
    ['a retry record', system('x', { recovery: { kind: 'retrying', reason: 'restart' } })],
    ['a failure', system('boom', { error: true })],
  ])('is nothing for %s: a retired recovery line or an error row', (_name, event) => {
    expect(lineOf(event)).toBeNull();
  });
});

describe('a line type this build does not know', () => {
  it('still parses the message and is worded from its content', () => {
    const wire = {
      type: 'chat.message',
      chatId: 'c1',
      seq: 1,
      role: 'system',
      content: 'Something a newer host said',
      line: { type: 'from_the_future', detail: 'x' },
    };
    const parsed = decode(JSON.stringify(wire));
    expect(parsed.type).toBe('chat.message');
    const message = parsed as ChatMessageEvent;
    expect(message.line).toBeUndefined();
    expect(lineOf(message)).toEqual({ type: 'notice', text: 'Something a newer host said' });
  });
});

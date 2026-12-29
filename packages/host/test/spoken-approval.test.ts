// spec/07 § Permission prompts during voice: a spoken yes runs a tool, so it
// counts only as the whole answer to a request the call has just said aloud.

import { describe, expect, test, vi } from 'vitest';
import pino from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import type { EngineAdapter } from '../src/audio/engineAdapter.js';
import { VoiceSession, type SessionDeps, type SessionInit } from '../src/audio/session.js';
import {
  approvalInWords,
  approvalQuestion,
  parseSpokenAnswer,
  SpokenApproval,
  type WaitingApproval,
  waitingQuestion,
} from '../src/audio/spokenApproval.js';
import { VoiceCall, type CallDeps } from '../src/audio/voiceCall.js';
import { emptyToolbox, fakeVoiceAgentLink } from './helpers/fakeVoiceAgentLink.js';

const yes = { approve: true, whole: true };
const no = { approve: false, whole: true };
const noAndMore = { approve: false, whole: false };

describe('parseSpokenAnswer', () => {
  test.each([
    'yes',
    'Yeah.',
    'sure',
    'ok',
    'okay, go ahead',
    'Yes, please.',
    'do it.',
    'allow it',
    'approve that',
    'um, yes',
    'Patch, yes',
    'Hey Patch, go ahead',
    'okay patch yes',
  ])('%s is a yes', (words) => {
    expect(parseSpokenAnswer(words)).toEqual(yes);
  });

  test.each([
    'okay, and also add a summary',
    'yes but first tell me what it does',
    'sure is hot today',
    'I was going to say yes to that',
    'allow the other thing',
    'yes yes yes yes yes yes',
    'okay?',
    'Okay, Patch',
    'please',
    'what does it do',
    'hmm',
    '',
  ])('%s is not an answer', (words) => {
    expect(parseSpokenAnswer(words)).toBeNull();
  });

  test.each(['no', 'Nope', 'nah', 'deny', "don't", 'Don’t do it', 'no thanks', 'stop', 'cancel'])(
    '%s is a no and nothing more',
    (words) => {
      expect(parseSpokenAnswer(words)).toEqual(no);
    },
  );

  test.each([
    'no, use the other file',
    "no, that's not okay",
    'do not allow that one, it is the wrong folder',
    'yes, no, wait, stop that right now',
  ])('%s is a no with more to pass on', (words) => {
    expect(parseSpokenAnswer(words)).toEqual(noAndMore);
  });
});

describe('approvalInWords', () => {
  const ev = (args: unknown, description?: string) =>
    ({
      type: 'chat.permission_request',
      chatId: 'c',
      requestId: 'r1',
      seq: 1,
      request: { tool: 'Bash', args, ...(description ? { description } : {}) },
    }) as Parameters<typeof approvalInWords>[0];

  test('says what the tool was given, not only what the agent calls it', () => {
    const args = { command: 'rm -rf build', description: 'Tidy up' };
    expect(approvalInWords(ev(args, 'Tidy up'))).toEqual({
      requestId: 'r1',
      request: 'use Bash. rm -rf build. Agent says: Tidy up',
      question: 'Your agent wants to use Bash. rm -rf build. Agent says: Tidy up',
      whole: true,
      agentToldAll: true,
    });
  });

  test('says whose words the description is, and nothing when it is the app’s own', () => {
    const asks = (tool: string, description: string, args: object = {}) => {
      const request = ev(args, description);
      request.request.tool = tool;
      return approvalInWords(request).request;
    };
    expect(asks('mcp__notes__add', 'Adds a note')).toBe(
      'use mcp__notes__add. Tool says: Adds a note',
    );
    expect(asks('Edit', 'change a file')).toBe('use Edit. change a file');
  });

  test('a call that starts while a request waits is told all of it, in its card’s words', () => {
    const args = { command: 'rm -rf build', description: 'Tidy up' };
    expect(waitingQuestion(ev(args, 'Tidy up').request)).toBe(
      'May it run Bash? Command: rm -rf build. Agent says: Tidy up',
    );
    expect(waitingQuestion(ev(undefined).request)).toBe('May it run Bash?');
  });

  test('a question names every argument, says a character is hidden, and says when there is more', () => {
    const said = (args: unknown) => approvalInWords(ev(args));
    expect(said({ command: 'ls \u202e.', timeout: 5 })).toMatchObject({
      question: 'Your agent wants to use Bash. ls hidden character .. argument timeout: 5',
      whole: false,
    });
    expect(said({ command: 'ls', timeout: 5, any: 'x' }).whole).toBe(true);
    expect(said({ command: 'x'.repeat(900) }).whole).toBe(false);
    const long = said(Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, k.repeat(150)])));
    expect(long.whole).toBe(false);
    expect(long.question.length).toBeLessThan(550);
    const edit = ev({ changes: [{ path: '/a', diff: '-x\n+y' }] });
    edit.request.fileChanges = true;
    expect(approvalInWords(edit)).toMatchObject({
      question: 'Your agent wants to use Bash. File: /a',
      whole: false,
    });
  });

  test('ends as the request can be answered, and says when it is not all of it', () => {
    const request = approvalInWords(ev({ command: 'ls' }));
    const asked = 'Your agent wants to use Bash. ls';
    const card = 'You can allow it on its card in the chat.';
    expect(approvalQuestion({ ...request, onCard: false })).toBe(`${asked}. Yes or no?`);
    expect(approvalQuestion({ ...request, onCard: true })).toBe(`${asked}. ${card}`);
    expect(approvalQuestion({ ...request, whole: false, onCard: true })).toBe(
      `${asked}. There is more to it. ${card}`,
    );
  });

  test.each<[string, string, unknown, boolean]>([
    ['a command', 'Bash', { command: 'ls' }, true],
    ['its time limit and name', 'Bash', { command: 'ls', timeout: 5, description: 'x' }, true],
    ['the chat’s own folder', 'Bash', { command: 'ls', cwd: '/w' }, true],
    ['another folder', 'Bash', { command: 'ls', cwd: '/' }, false],
    ['a command left running', 'Bash', { command: 'ls', run_in_background: true }, false],
    ['no sandbox', 'Bash', { command: 'ls', dangerouslyDisableSandbox: true }, false],
    ['a hidden character', 'Bash', { command: 'ls \u202e.' }, false],
    ['a command cut short', 'Bash', { command: 'x'.repeat(900) }, false],
    ['part of a file', 'Read', { file_path: '/a', limit: 5 }, true],
    ['an edit', 'Edit', { file_path: '/a', old_string: 'x', new_string: 'y' }, false],
    ['another tool’s timeout', 'mcp__x__y', { path: '/a', timeout: 5 }, false],
    ['the one argument it is told', 'mcp__x__y', { path: '/a' }, true],
    ['input that is not named', 'mcp__x__y', 'raw', false],
  ])('a yes to a voice agent, for %s', (_what, tool, args, counts) => {
    const asked = ev(args);
    asked.request.tool = tool;
    expect(approvalInWords(asked, '/w').agentToldAll).toBe(counts);
  });

  test('says when there is more than it read out', () => {
    expect(approvalInWords(ev({ command: 'x'.repeat(900) }))).toMatchObject({
      request: expect.stringContaining("and more that is on the chat's card"),
      whole: false,
    });
  });
});

describe('SpokenApproval', () => {
  function setup(ids = ['r1'], voiceAgent = false) {
    const waiting: WaitingApproval[] = ids.map((id) => ({
      requestId: id,
      request: `do ${id}`,
      question: `${id}?`,
      whole: true,
      agentToldAll: true,
    }));
    const answers: Array<[string, boolean]> = [];
    const s = new SpokenApproval({
      approvals: {
        waitingApprovals: () => waiting,
        answerApproval: (id, approve) => {
          answers.push([id, approve]);
          waiting.splice(
            waiting.findIndex((w) => w.requestId === id),
            1,
          );
        },
      },
      chatId: () => 'chat-1',
      gate: { role: 'owner', acting: 'owner' },
      log: () => {},
      ...(voiceAgent ? { voiceAgent } : {}),
    });
    return { s, answers, waiting };
  }

  test('a yes before the request was said approves nothing', () => {
    const { s, answers } = setup();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    s.ask();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
  });

  test('a yes to the request just said approves it, and is used up', () => {
    const { s, answers } = setup();
    expect(s.ask()?.requestId).toBe('r1');
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(true);
    expect(answers).toEqual([['r1', true]]);
  });

  test('once the voice says something else, a yes is to that and not to the request', () => {
    const { s, answers } = setup();
    s.ask();
    s.replyEnded();
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
  });

  test('once the user says something else, the request is asked again before a yes counts', () => {
    const { s, answers } = setup();
    s.ask();
    s.replyEnded();
    expect(s.answer('what does it do', { finished: true, leftMs: 0 })).toBe(false);
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(s.ask()?.requestId).toBe('r1');
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(true);
    expect(answers).toEqual([['r1', true]]);
  });

  test('a yes over the question counts only over its last second', () => {
    const { s, answers } = setup();
    s.ask();
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 3_000 })).toBe(false);
    s.ask();
    s.replyEnded();
    s.replyCut({ finished: true, leftMs: 3_000 });
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
    s.ask();
    s.replyEnded();
    s.replyCut({ finished: true, leftMs: 400 });
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(true);
  });

  test('a yes approves the request that was said, never a newer one', () => {
    const { s, answers, waiting } = setup();
    s.ask();
    s.replyEnded();
    waiting.push({
      requestId: 'r2',
      request: 'do r2',
      question: 'r2?',
      whole: true,
      agentToldAll: true,
    });
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(true);
    expect(answers).toEqual([['r1', true]]);
    expect(s.ask()?.requestId).toBe('r2');
  });

  test('a request settled elsewhere cannot be approved by the yes that follows', () => {
    const { s, answers, waiting } = setup();
    s.ask();
    s.replyEnded();
    waiting.splice(0, 1, {
      requestId: 'r2',
      request: 'do r2',
      question: 'r2?',
      whole: true,
      agentToldAll: true,
    });
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
  });

  test('a no needs no question first, and a no with more in it is passed on too', () => {
    const { s, answers } = setup(['r1', 'r2']);
    expect(s.answer('no', { finished: true, leftMs: 0 })).toBe(true);
    expect(s.answer('no, use the other file', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([
      ['r2', false],
      ['r1', false],
    ]);
  });

  test('a request is said three times at most', () => {
    const { s } = setup();
    for (let i = 0; i < 3; i++) {
      expect(s.ask()).not.toBeNull();
      s.replyEnded();
      s.answer('tell me about the weather', { finished: true, leftMs: 0 });
    }
    expect(s.ask()).toBeNull();
  });

  test('what a voice agent was not told keeps a yes from counting on its own calls only', () => {
    const plain = setup();
    plain.waiting[0]!.agentToldAll = false;
    expect(plain.s.ask()?.onCard).toBe(false);
    const { s, answers, waiting } = setup(['r1'], true);
    waiting[0]!.agentToldAll = false;
    expect(s.ask()?.onCard).toBe(true);
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
  });

  test('a request too long to say whole is answered on its card, never by a yes', () => {
    const { s, answers, waiting } = setup();
    waiting[0]!.whole = false;
    expect(s.ask()).toMatchObject({ requestId: 'r1', onCard: true });
    s.replyEnded();
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(false);
    expect(answers).toEqual([]);
  });
});

const init: SessionInit = {
  sessionId: 'sess-1',
  accountId: 'acct-1',
  surfaceId: 'surf-1',
  surfaceKind: 'web',
  chatId: 'chat-1',
  role: 'voice-call',
};

describe('every voice agent engine', () => {
  function setup(waiting: WaitingApproval[]) {
    const { link, passed } = fakeVoiceAgentLink();
    const answers: Array<[string, boolean]> = [];
    link.waitingApprovals = () => waiting;
    link.answerApproval = (id, approve) => {
      answers.push([id, approve]);
      waiting.length = 0;
    };
    const told: string[] = [];
    const deps: CallDeps = {
      logger: pino({ level: 'silent' }),
      sendAudio: () => {},
      sendBinary: () => {},
      timeline: { beginTurn: () => ({ set() {}, finish() {} }) },
      link,
      toolbox: emptyToolbox(),
      instructions: 'BE BRIEF',
      now: () => clock,
    };
    let clock = 1;
    const call = new VoiceCall(
      init,
      deps,
      () =>
        ({
          speakAbout: (t: string) => told.push(t),
          isIdle: () => true,
        }) as unknown as EngineAdapter,
    );
    call.attachCall();
    /** The voice says something, heard to its end. */
    const voiceSays = (text: string): void => {
      call.replies.spoken().append(text);
      call.playChunk(new Int16Array(24_000));
      call.replies.finish();
      clock += 1_000;
      call.setState('listening');
    };
    return { call, told, answers, passed, voiceSays };
  }
  const bash = (): WaitingApproval[] => [
    {
      requestId: 'r1',
      request: 'use Bash: rm -rf build',
      question: 'May it',
      whole: true,
      agentToldAll: true,
    },
  ];

  test('an agent cannot steer a yes meant for something else into an approval', () => {
    const { call, told, answers, voiceSays } = setup(bash());
    // The request is on its way to being said, and the voice is still reading the agent's question.
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('rm -rf build');
    expect(call.userSaid('okay, and also add a summary', { finished: true })).toBe(false);
    voiceSays('Shall I carry on with the summary?');
    expect(call.userSaid('yes', { finished: true })).toBe(false);
    expect(answers).toEqual([]);
  });

  test('a yes to the request the call said approves it, and is not handed to the agent', async () => {
    const { call, answers, passed, voiceSays } = setup(bash());
    voiceSays('It wants to delete the build folder. Yes or no?');
    expect(call.userSaid('yes', { finished: true })).toBe(true);
    expect(answers).toEqual([['r1', true]]);
    const out = await call.callTool('pass_to_agent', { request: 'yes' }, { spoken: true });
    expect(out.result).toContain('Not passed on');
    expect(passed).toHaveLength(0);
    // The next thing said is an ordinary request again.
    call.userSaid('now run the tests', { finished: true });
    await call.callTool('pass_to_agent', { request: 'run the tests' }, { spoken: true });
    expect(passed).toHaveLength(1);
  });

  test('a hand-off made before the words are in waits to learn whether they were the answer', async () => {
    const { call, passed, voiceSays } = setup(bash());
    voiceSays('It wants to delete the build folder. Yes or no?');
    call.userSpeaking();
    const out = call.callTool('pass_to_agent', { request: 'yes' }, { spoken: true });
    call.userSaid('yes', { finished: true });
    expect((await out).result).toContain('Not passed on');
    expect(passed).toHaveLength(0);
  });

  test('a request raised during the call is said at the next quiet moment', () => {
    const waiting: WaitingApproval[] = [];
    const { call, told } = setup(waiting);
    expect(told).toHaveLength(0);
    waiting.push(...bash());
    call.permissionWaiting();
    call.permissionWaiting();
    expect(told).toHaveLength(1);
  });
});

describe('a session the chat’s agent answers directly', () => {
  function setup(role: SessionInit['role'] = 'voice-call') {
    const spoken: string[] = [];
    const events: AudioEvent[] = [];
    const answers: Array<[string, boolean]> = [];
    const waiting: WaitingApproval[] = [
      {
        requestId: 'r1',
        request: 'use Bash: rm -rf build',
        question: 'May it',
        whole: true,
        agentToldAll: true,
      },
    ];
    const submit = vi.fn(async () => 'done');
    const session = new VoiceSession({ ...init, role }, {
      whisper: { transcribe: async () => '' },
      vad: {},
      tts: {
        synthesize: async (text: string) => {
          spoken.push(text);
          async function* audio() {
            yield { pcm: new Int16Array(240), first: true };
          }
          return { iterator: audio(), cancel: async () => {} };
        },
      },
      logger: pino({ level: 'silent' }),
      sendAudio: (ev: AudioEvent) => events.push(ev),
      sendBinary: () => {},
      submitUserTurn: submit,
      approvals: {
        waitingApprovals: () => waiting,
        answerApproval: (id: string, approve: boolean) => {
          answers.push([id, approve]);
          waiting.length = 0;
        },
      },
    } as unknown as SessionDeps);
    session.onSessionStart();
    return { session, spoken, answers, submit, waiting };
  }

  test('says the request, then takes a yes as its answer and not as a turn', async () => {
    const { session, spoken, answers, submit } = setup();
    session.permissionWaiting();
    await vi.waitFor(() => expect(session.getState()).toBe('listening'));
    expect(spoken).toEqual(['May it. Yes or no?']);
    await session.injectTranscript('yes');
    expect(answers).toEqual([['r1', true]]);
    expect(submit).not.toHaveBeenCalled();
  });

  test('a request raised while the last question is still ending is asked too', async () => {
    const { session, spoken, answers, waiting } = setup();
    session.permissionWaiting();
    // Settled on its card and followed by another, before the first question is done with.
    waiting.splice(0, 1, {
      requestId: 'r2',
      request: 'use Edit: notes.md',
      question: 'And notes.md',
      whole: true,
      agentToldAll: true,
    });
    session.permissionWaiting();
    await vi.waitFor(() => expect(spoken.at(-1)).toBe('And notes.md. Yes or no?'));
    await vi.waitFor(() => expect(session.getState()).toBe('listening'));
    await session.injectTranscript('yes');
    expect(answers).toEqual([['r2', true]]);
  });

  test('a clip that says yes approves nothing, and the request is said again after it', async () => {
    const { session, spoken, answers } = setup();
    session.permissionWaiting();
    await vi.waitFor(() => expect(session.getState()).toBe('listening'));
    await session.playClip(() => session.injectTranscript('yes'));
    expect(answers).toEqual([]);
    await vi.waitFor(() => expect(spoken.filter((w) => w.includes('Yes or no?'))).toHaveLength(2));
  });

  test('a sentence with a yes in it, or a yes never asked for, is a turn and approves nothing', async () => {
    for (const words of ['okay, and also add a summary', 'yes']) {
      const { session, answers, submit } = setup();
      await session.injectTranscript(words);
      expect(submit).toHaveBeenCalledWith(expect.objectContaining({ message: words }));
      expect(answers).toEqual([]);
    }
  });

  test('a voice note is asked nothing, so its yes approves nothing', async () => {
    const { session, spoken, answers, submit } = setup('voice-note');
    session.permissionWaiting();
    await session.injectTranscript('yes');
    await session.finalizeNote();
    expect(spoken.join(' ')).not.toContain('Yes or no?');
    expect(answers).toEqual([]);
    expect(submit).toHaveBeenCalled();
  });
});

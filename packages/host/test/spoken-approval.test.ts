// spec/07 § Permission prompts during voice: a spoken yes runs a tool, so it
// counts only as the whole answer to a request the call has just said aloud.

import { describe, expect, test, vi } from 'vitest';
import pino from 'pino';
import type { AudioEvent } from '@patch/wire/audio';
import type { EngineAdapter } from '../src/audio/engineAdapter.js';
import { VoiceSession, type SessionDeps, type SessionInit } from '../src/audio/session.js';
import {
  approvalInWords,
  parseSpokenAnswer,
  SpokenApproval,
  type WaitingApproval,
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
      request: 'use Bash: rm -rf build: Tidy up',
      question: 'Your agent wants to use Bash. rm -rf build. Agent says: Tidy up. Yes or no?',
    });
  });

  test('a question names every argument, says a character is hidden, and says when there is more', () => {
    const question = (args: unknown) => approvalInWords(ev(args)).question;
    expect(question({ command: 'ls \u202e.', timeout: 5 })).toBe(
      'Your agent wants to use Bash. ls hidden character .. argument timeout: 5. Yes or no?',
    );
    const more = /There is more on the chat's card\. Yes or no\?$/;
    expect(question({ command: 'ls', timeout: 5 })).not.toMatch(more);
    expect(question({ command: 'x'.repeat(900) })).toMatch(more);
    const long = Object.fromEntries(['a', 'b', 'c', 'd'].map((k) => [k, k.repeat(150)]));
    expect(question(long)).toMatch(more);
    expect(question(long).length).toBeLessThan(550);
    const edit = ev({ changes: [{ path: '/a', diff: '-x\n+y' }] });
    edit.request.fileChanges = true;
    expect(approvalInWords(edit).question).toMatch(/File: \/a\. There is more/);
  });

  test('says when there is more than it read out', () => {
    expect(approvalInWords(ev({ command: 'x'.repeat(900) })).request).toContain(
      "and more that is on the chat's card",
    );
  });
});

describe('SpokenApproval', () => {
  function setup(ids = ['r1']) {
    const waiting: WaitingApproval[] = ids.map((id) => ({
      requestId: id,
      request: `do ${id}`,
      question: `${id}?`,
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
    waiting.push({ requestId: 'r2', request: 'do r2', question: 'r2?' });
    expect(s.answer('yes', { finished: true, leftMs: 0 })).toBe(true);
    expect(answers).toEqual([['r1', true]]);
    expect(s.ask()?.requestId).toBe('r2');
  });

  test('a request settled elsewhere cannot be approved by the yes that follows', () => {
    const { s, answers, waiting } = setup();
    s.ask();
    s.replyEnded();
    waiting.splice(0, 1, { requestId: 'r2', request: 'do r2', question: 'r2?' });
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
    { requestId: 'r1', request: 'use Bash: rm -rf build', question: 'May it?' },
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
    const out = await call.callTool('pass_to_agent', { request: 'yes' });
    expect(out.result).toContain('Not passed on');
    expect(passed).toHaveLength(0);
    // The next thing said is an ordinary request again.
    call.userSaid('now run the tests', { finished: true });
    await call.callTool('pass_to_agent', { request: 'run the tests' });
    expect(passed).toHaveLength(1);
  });

  test('a hand-off made before the words are in waits to learn whether they were the answer', async () => {
    const { call, passed, voiceSays } = setup(bash());
    voiceSays('It wants to delete the build folder. Yes or no?');
    call.userSpeaking();
    const out = call.callTool('pass_to_agent', { request: 'yes' });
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
      { requestId: 'r1', request: 'use Bash: rm -rf build', question: 'May it?' },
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
    expect(spoken).toEqual(['May it?']);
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
      question: 'And notes.md?',
    });
    session.permissionWaiting();
    await vi.waitFor(() => expect(spoken.at(-1)).toBe('And notes.md?'));
    await vi.waitFor(() => expect(session.getState()).toBe('listening'));
    await session.injectTranscript('yes');
    expect(answers).toEqual([['r2', true]]);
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

import { describe, expect, it } from 'vitest';
import { agentFrame, inboundOfTurn, whenIdleNote, whileWorkingNote } from '../src/chat/prompt.js';
import { noteBlock } from '../src/notes.js';

// spec/04 § Messages not from the person — the agent is told, in front of every message the person
// did not write, that it is automatic and where it came from; the person's own messages carry no label.

const label = (req: Parameters<typeof inboundOfTurn>[0]) => {
  const inbound = inboundOfTurn(req);
  return { idle: whenIdleNote(inbound), working: whileWorkingNote(inbound) };
};

describe('the label on a message the person did not write', () => {
  it('names the chat a patch_send_to came from', () => {
    expect(
      label({ chatId: 'c', message: '[from Release notes; chat 01X] ready', origin: 'machine' }),
    ).toEqual({
      idle: 'An automatic message (From: Release notes):\n\n',
      working: 'An automatic message (From: Release notes) arrived while you were working:\n\n',
    });
  });

  it('names an untitled sending chat by its id', () => {
    expect(label({ chatId: 'c', message: '[from chat 01X] hi', origin: 'machine' }).idle).toBe(
      'An automatic message (From: chat 01X):\n\n',
    );
  });

  it('names the Manager’s finished chats, reading past the notes in front', () => {
    const message =
      noteBlock('Finished · Fix the build', 'Last reply:\nDone.') +
      '1 chat finished in the last 30 min.';
    expect(label({ chatId: 'c', message, origin: 'machine' }).idle).toBe(
      'An automatic message (Chats finished):\n\n',
    );
  });

  it('names a wake, a watch, a job and a hook block', () => {
    expect(label({ chatId: 'c', message: '[wake] check CI', origin: 'machine' }).idle).toBe(
      'An automatic message (Scheduled wake):\n\n',
    );
    expect(label({ chatId: 'c', message: '[watch] 1 chat changed', origin: 'machine' }).idle).toBe(
      'An automatic message (Watch update):\n\n',
    );
    expect(label({ chatId: 'c', message: 'Run the report', jobTrigger: true }).idle).toBe(
      'An automatic message (Job fired):\n\n',
    );
    expect(
      label({
        chatId: 'c',
        message: 'Use the vault',
        hookTrigger: { hooks: [{ hookId: 'h', hookName: 'vault' }] },
      }).idle,
    ).toBe('An automatic message (Blocked by hook):\n\n');
  });

  it('keeps the plain label for a machine turn with nothing more specific to say', () => {
    expect(label({ chatId: 'c', message: 'something', origin: 'machine' })).toEqual({
      idle: 'An automatic message:\n\n',
      working: 'An automatic message arrived while you were working:\n\n',
    });
  });

  it('leaves the person’s own messages unlabelled, and what they started with a control', () => {
    expect(label({ chatId: 'c', message: 'hello' })).toEqual({
      idle: undefined,
      working: 'The user sent a message while you were working:\n\n',
    });
    expect(label({ chatId: 'c', message: '[Pad] moved the header', jobTrigger: true }).idle).toBe(
      undefined,
    );
    expect(
      label({ chatId: 'c', message: 'The user says they have done this: x', origin: 'machine' })
        .idle,
    ).toBe(undefined);
  });
});

describe('what the agent is told around a job fire', () => {
  const job = {
    kind: 'job' as const,
    jobId: 'j',
    name: 'Phone',
    autonomy: 'Work alone.',
    event: { payload: { subject: 'Hi' }, webhook: { id: 'a', name: 'Phone' } },
  };
  const frame = (j: typeof job | undefined) =>
    agentFrame(
      inboundOfTurn({ chatId: 'c', message: 'go', jobTrigger: true, ...(j ? { job: j } : {}) }),
      j,
    );

  it('puts the autonomy prompt after the label and the request after the message, naming the webhook that sent it', () => {
    expect(frame(job)).toEqual({
      whenIdle: 'An automatic message (Phone webhook):\n\nWork alone.\n\n',
      whileWorking:
        'An automatic message (Phone webhook) arrived while you were working:\n\nWork alone.\n\n',
      after: `\n\nTrigger event:\n\`\`\`json\n${JSON.stringify(job.event, null, 2)}\n\`\`\``,
    });
  });

  it('adds nothing for a fire from a server that has not stamped one', () => {
    expect(frame(undefined)).toEqual({
      whenIdle: 'An automatic message (Job fired):\n\n',
      whileWorking: 'An automatic message (Job fired) arrived while you were working:\n\n',
    });
  });
});

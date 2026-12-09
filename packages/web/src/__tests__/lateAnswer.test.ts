import { describe, it, expect } from 'vitest';
import { lateAnswerMessage } from '../lib/lateAnswer.js';
import type { ChatEventEntry } from '../stores/chatStore.js';

const Q = 'Which rule?';
const base = (over: Partial<ChatEventEntry> = {}): ChatEventEntry => ({
  seq: 1,
  kind: 'permission',
  tool: 'AskUserQuestion',
  requestId: 'r',
  toolArgs: {
    questions: [
      {
        header: 'Rule',
        question: Q,
        multiSelect: false,
        options: [{ label: 'A', description: 'a' }],
      },
    ],
  },
  at: 0,
  permissionResolved: 'approve',
  permissionAnswers: { [Q]: 'typed text' },
  ...over,
});

describe('lateAnswerMessage', () => {
  it('builds a message from an optimistically answered card', () => {
    expect(lateAnswerMessage(base())).toContain(`${Q} typed text`);
  });
  it('is null for cancelled, already-failed or unanswered cards', () => {
    expect(lateAnswerMessage(base({ permissionResolved: 'deny' }))).toBeNull();
    expect(lateAnswerMessage(base({ permissionCancelled: true }))).toBeNull();
    expect(lateAnswerMessage(base({ permissionAnswers: undefined }))).toBeNull();
  });
});

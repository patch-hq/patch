import { expect, it } from 'vitest';
import { archiveLosesGoal, type ChatRow } from '../src/index.js';
import { goalSetOf } from '../src/testing/index.js';

const row = (over: Partial<ChatRow>) => ({ status: 'active', goalSet: null, ...over }) as ChatRow;

it('loses a goal only when one is open and the chat is not already archived', () => {
  const open = (phase: 'working' | 'needs_you' | 'waiting' | 'paused' | 'met' | 'impossible') =>
    row({ goalSet: goalSetOf('x', { phase }) });
  for (const phase of ['working', 'needs_you', 'waiting', 'paused'] as const)
    expect(archiveLosesGoal([open(phase)])).toBe(true);
  for (const phase of ['met', 'impossible'] as const)
    expect(archiveLosesGoal([open(phase)])).toBe(false);
  expect(archiveLosesGoal([row({}), undefined])).toBe(false);
  expect(archiveLosesGoal([row({ status: 'archived', goalSet: goalSetOf('x') })])).toBe(false);
  expect(archiveLosesGoal([row({}), open('working')])).toBe(true);
});

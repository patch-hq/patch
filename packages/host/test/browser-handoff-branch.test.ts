// A browser hand-off registers as a blocker of the track that made it: a side
// branch's is released by that branch's stop only, the main track's by the main
// track's stop only. Stubbed browser, so it needs no Chromium.
import { it, expect } from 'vitest';
import pino from 'pino';
import type { BrowserManager } from '../src/browser.js';
import { BrowserHandoff } from '../src/browserHandoff.js';
import { TurnControl } from '../src/turnControl.js';

function setup() {
  const browser = {
    beginHandoff: () => undefined,
    endHandoff: () => undefined,
    redactedUrl: () => 'https://example.com/',
    ownerOf: () => 'c1',
    isOpen: () => true,
    isHandedOff: () => true,
    driverOf: () => 'user',
    viewerOf: () => undefined,
    screencast: async () => ({ stop: async () => undefined }),
    setViewerViewport: async () => undefined,
    setDriver: () => undefined,
  } as unknown as BrowserManager;
  const turns = new TurnControl();
  const handoff = new BrowserHandoff({
    browser,
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    blockers: turns,
    defaultTimeoutMs: 60_000,
  });
  return { turns, handoff };
}

const ask = (h: BrowserHandoff, branchId?: string) =>
  h.request({ chatId: 'c1', tabId: 't', reason: 'sign in', ...(branchId ? { branchId } : {}) });

it("a side branch's stop releases its hand-off and leaves the main track's", async () => {
  const { turns, handoff } = setup();
  turns.begin('c1', new AbortController());
  turns.begin('c1', new AbortController(), 'b1');
  const side = ask(handoff, 'b1');
  const main = ask(handoff);
  expect(
    turns
      .blockers('c1')
      .map((b) => b.branchId)
      .sort(),
  ).toEqual(['b1', undefined]);

  turns.end('c1', 'stopped', 'b1');
  expect((await side).outcome).toBe('cancelled');
  expect(turns.blockers('c1').map((b) => b.branchId)).toEqual([undefined]);

  turns.end('c1', 'stopped');
  expect((await main).outcome).toBe('cancelled');
});

it("the main track's stop releases its hand-off and leaves the side branch's", async () => {
  const { turns, handoff } = setup();
  turns.begin('c1', new AbortController());
  turns.begin('c1', new AbortController(), 'b1');
  const side = ask(handoff, 'b1');
  const main = ask(handoff);

  turns.end('c1', 'stopped');
  expect((await main).outcome).toBe('cancelled');
  expect(turns.blockers('c1').map((b) => b.branchId)).toEqual(['b1']);

  turns.end('c1', 'stopped', 'b1');
  expect((await side).outcome).toBe('cancelled');
});

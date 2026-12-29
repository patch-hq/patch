// The short line a browser hand-off states for the header pill, and the blocker
// carrying it (the host's chat facts read blockers).
import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { BrowserManager } from '../src/browser.js';
import { BrowserHandoff, handoffLabel } from '../src/browserHandoff.js';
import { TurnControl } from '../src/turnControl.js';

describe('handoffLabel', () => {
  it('takes the first sentence without its full stop', () => {
    expect(
      handoffLabel(
        'Please sign in to Cloudflare in this tab. Then tap Done when you see the dashboard.',
      ),
    ).toBe('Please sign in to Cloudflare in this tab');
  });
  it('cuts a long sentence at a word with an ellipsis', () => {
    const out = handoffLabel('word '.repeat(60))!;
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.endsWith('word…')).toBe(true);
  });
  it('states nothing for an empty reason', () => {
    expect(handoffLabel('  \n ')).toBeUndefined();
  });
});

it('the blocker a hand-off registers carries the label', async () => {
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
  turns.begin('c1', new AbortController());
  const p = handoff.request({
    chatId: 'c1',
    tabId: 't',
    reason: 'Sign in to Cloudflare. Then tap Done.',
  });
  expect(turns.blockers('c1')[0]).toMatchObject({
    kind: 'handoff',
    label: 'Sign in to Cloudflare',
  });
  turns.blockers('c1')[0]!.release('stop' as never);
  await p;
});

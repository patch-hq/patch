// A live call reads the replies itself, so read-everything stands down while one is open.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderRN } from './testUtils/render';
import { useVoiceStore } from '../src/stores/voiceStore';
import { useReadAloud } from '../src/lib/readAloud';
import { useReadEverything } from '../src/lib/readEverything';
import type { ChatEventEntry } from '../src/stores/chatStore';

const reply = (seq: number): ChatEventEntry =>
  ({
    seq,
    kind: 'message',
    role: 'assistant',
    content: 'Hello there.',
    messageAt: Date.now(),
  }) as unknown as ChatEventEntry;

function Probe({ timeline }: { timeline: ChatEventEntry[] }): null {
  useReadEverything('c1', timeline);
  return null;
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(async () => {
  await tick();
  useVoiceStore.setState({ activeSession: null } as never);
  useReadAloud.setState({ readAll: true } as never);
});

describe('read everything during a call', () => {
  it('speaks a fresh reply with no call open', async () => {
    const speak = vi.fn();
    useReadAloud.setState({ speak } as never);
    const r = renderRN(<Probe timeline={[reply(1)]} />);
    r.update(<Probe timeline={[reply(1), reply(2)]} />);
    await tick();
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('does not speak while a call is open', async () => {
    const speak = vi.fn();
    useReadAloud.setState({ speak } as never);
    useVoiceStore.setState({
      activeSession: { sessionId: '', chatId: 'c1', audioUrl: '', startedAt: 1 },
    } as never);
    const r = renderRN(<Probe timeline={[reply(1)]} />);
    r.update(<Probe timeline={[reply(1), reply(2)]} />);
    await tick();
    expect(speak).not.toHaveBeenCalled();
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneTree } from '../components/PaneTree.js';
import { registerComposerMic } from '../lib/composerMic.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { usePadsStore } from '../stores/padsStore.js';
import { chat, jobs, single } from './layoutFixtures.js';

const unregister: (() => void)[] = [];
const mic = () => ({ down: vi.fn(), up: vi.fn() });
const register = (chatId: string, m: ReturnType<typeof mic>): void => {
  unregister.push(registerComposerMic(chatId, m));
};

beforeEach(() => {
  usePadsStore.setState({ refresh: vi.fn(() => Promise.resolve()) } as never);
  useLayoutStore.getState().load(single([chat('a'), chat('b')]));
  useDictationSessionStore.getState()._reset();
});
afterEach(() => {
  unregister.splice(0).forEach((u) => u());
  useDictationSessionStore.getState()._reset();
});

const mount = () => render(<PaneTree ws={null} navSlot={false} />);
const click = (chatId: string) => fireEvent.click(screen.getByTestId(`tab-mic-${chatId}`));

describe('tab mic', () => {
  it('taps the mic of the chat whose tab it sits on, and brings that tab forward', () => {
    const a = mic();
    const b = mic();
    register('a', a);
    register('b', b);
    mount();
    click('b');
    expect(b.down).toHaveBeenCalledTimes(1);
    expect(b.up).toHaveBeenCalledTimes(1);
    expect(b.down.mock.calls[0]?.[0]).toBe(b.up.mock.calls[0]?.[0]);
    expect(a.down).not.toHaveBeenCalled();
    expect(screen.getByTestId('tab-w1-t1').getAttribute('aria-selected')).toBe('true');
  });

  it('starts a composer that mounts after the click', () => {
    mount();
    click('b');
    const b = mic();
    register('b', b);
    expect(b.down).toHaveBeenCalledTimes(1);
    expect(b.up).toHaveBeenCalledTimes(1);
  });

  it('stops a dictation already running into the chat instead of tapping again', () => {
    const b = mic();
    register('b', b);
    const stop = vi.fn();
    const token = useDictationSessionStore
      .getState()
      .begin({ kind: 'composer', id: 'b', label: 'b' }, { stop, cancel: vi.fn() });
    useDictationSessionStore.getState().setPhase(token, 'listening');
    mount();
    expect(screen.getByTestId('tab-mic-b').getAttribute('aria-pressed')).toBe('true');
    click('b');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(b.down).not.toHaveBeenCalled();
  });

  it('is not offered on a tab that has no input', () => {
    useLayoutStore.getState().load(single([chat('a'), jobs]));
    mount();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getAllByTestId(/^tab-mic-/)).toHaveLength(1);
  });
});

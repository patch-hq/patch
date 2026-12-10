import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActiveWs, type PatchWs } from '../api/ws.js';
import { TopBar } from '../components/TopBar.js';
import { focusedRef } from '../model/select.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout } from './layoutFixtures.js';

const send = vi.fn();

const store = () => useLayoutStore.getState();
const key = (init: KeyboardEventInit, target: EventTarget = document.body) =>
  fireEvent.keyDown(target, init);

beforeEach(() => {
  send.mockClear();
  setActiveWs({ send } as unknown as PatchWs);
  store().load(layout(group('g1', [chat('a')]), 'g1'));
  useBrowserHandoffStore.setState({ frames: {} });
});

describe('TopBar on a tab with history', () => {
  it('back and forward are disabled until there is somewhere to go', () => {
    render(<TopBar />);
    expect((screen.getByTestId('nav-back') as HTMLButtonElement).disabled).toBe(true);
    act(() => store().navigate('g1-t0', chat('b')));
    expect((screen.getByTestId('nav-back') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('nav-forward') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the buttons step the focused tab’s history', () => {
    render(<TopBar />);
    act(() => store().navigate('g1-t0', chat('b')));
    fireEvent.click(screen.getByTestId('nav-back'));
    expect(focusedRef(store())).toEqual(chat('a'));
    fireEvent.click(screen.getByTestId('nav-forward'));
    expect(focusedRef(store())).toEqual(chat('b'));
  });

  it('⌘← and ⌘→ do the same, once, and leave text fields alone', () => {
    render(
      <>
        <TopBar />
        <input data-testid="field" />
      </>,
    );
    act(() => store().navigate('g1-t0', chat('b')));
    act(() => store().navigate('g1-t0', chat('c')));
    key({ key: 'ArrowLeft', metaKey: true });
    expect(focusedRef(store())).toEqual(chat('b'));
    key({ key: 'ArrowLeft', metaKey: true }, screen.getByTestId('field'));
    expect(focusedRef(store())).toEqual(chat('b'));
    key({ key: 'ArrowRight', metaKey: true });
    expect(focusedRef(store())).toEqual(chat('c'));
  });

  it('keys do nothing when there is nowhere to go', () => {
    render(<TopBar />);
    key({ key: 'ArrowLeft', metaKey: true });
    expect(focusedRef(store())).toEqual(chat('a'));
  });
});

describe('TopBar on a browser tab', () => {
  const frame = {
    tabId: 't',
    data: '',
    width: 1,
    height: 1,
    url: 'u',
    title: 't',
    inputVersion: 2,
  };

  beforeEach(() => {
    store().load(layout(group('g1', [{ kind: 'browser', chatId: 'a' }]), 'g1'));
  });

  it('drives the page, not the tab’s history', () => {
    render(<TopBar />);
    act(() =>
      useBrowserHandoffStore.setState({
        frames: { a: { ...frame, canGoBack: true, canGoForward: false } },
      }),
    );
    fireEvent.click(screen.getByTestId('nav-back'));
    expect(send).toHaveBeenCalledWith({
      type: 'patch.browser_view.input',
      chatId: 'a',
      tabId: 't',
      input: { kind: 'nav', action: 'back' },
    });
    expect((screen.getByTestId('nav-forward') as HTMLButtonElement).disabled).toBe(true);
    key({ key: 'ArrowLeft', metaKey: true });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('is disabled while the host reports no page history', () => {
    render(<TopBar />);
    expect((screen.getByTestId('nav-back') as HTMLButtonElement).disabled).toBe(true);
  });

  it('is disabled when the host cannot take navigation input', () => {
    useBrowserHandoffStore.setState({
      frames: { a: { ...frame, inputVersion: 1, canGoBack: true, canGoForward: true } },
    });
    render(<TopBar />);
    expect((screen.getByTestId('nav-back') as HTMLButtonElement).disabled).toBe(true);
  });
});

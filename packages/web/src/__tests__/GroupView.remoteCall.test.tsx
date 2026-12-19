// spec/07 § A call can move between devices: the call-in-progress strip is on
// every page, not only chats. A chat tab draws its own under its header; any
// other page gets it from GroupView, in the focused group only.
import type { JSX } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaneTree } from '../components/PaneTree.js';
import { TAB_KINDS } from '../layout/tabKinds.js';
import type { Layout, Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, group, jobs, layout, split, ws } from './layoutFixtures.js';
import { clearCalls, seedCall, signInAsSelf } from './helpers/calls.js';

const original = {
  chat: TAB_KINDS.chat.Content,
  settings: TAB_KINDS.settings.Content,
  jobs: TAB_KINDS.jobs.Content,
};

function load(l: Layout): void {
  useLayoutStore.getState().load(l);
}

beforeEach(() => {
  const Marker = (): JSX.Element => <div data-testid="page" />;
  TAB_KINDS.chat.Content = Marker as never;
  TAB_KINDS.settings.Content = Marker as never;
  TAB_KINDS.jobs.Content = Marker as never;
  useUiStore.setState({ zenMode: false });
  clearCalls();
  signInAsSelf();
});
afterEach(() => {
  TAB_KINDS.chat.Content = original.chat;
  TAB_KINDS.settings.Content = original.settings;
  TAB_KINDS.jobs.Content = original.jobs;
  clearCalls();
});

const settings: Ref = { kind: 'settings' };

describe('call strip on non-chat pages', () => {
  it('shows on a settings page while another device holds a call, and goes when it ends', () => {
    load(layout(group('g1', 'w1'), 'g1', ws('w1', [settings])));
    render(<PaneTree ws={null} navSlot={false} />);
    expect(screen.queryByTestId('remote-call')).toBeNull();
    act(() => void seedCall('c1', { surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(screen.getByTestId('remote-call').textContent).toContain(
      'Call in progress on your phone',
    );
    expect(screen.getByTestId('remote-call-switch')).toBeTruthy();
    expect(screen.getByTestId('remote-call-end')).toBeTruthy();
    act(() => clearCalls());
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });

  it('is not drawn by the group for a chat tab (the chat draws its own under its header)', () => {
    load(layout(group('g1', 'w1'), 'g1', ws('w1', [chat('a')])));
    render(<PaneTree ws={null} navSlot={false} />);
    act(() => void seedCall('a', { surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });

  it('shows once in a split, in the focused group only', () => {
    load(
      layout(
        split('s', 'row', group('g1', 'w1'), group('g2', 'w2')),
        'g2',
        ws('w1', [settings]),
        ws('w2', [jobs]),
      ),
    );
    render(<PaneTree ws={null} navSlot={false} />);
    act(() => void seedCall('c1', { surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(screen.getAllByTestId('remote-call')).toHaveLength(1);
    expect(
      screen.getByTestId('group-content-g2').querySelector('[data-testid="remote-call"]'),
    ).not.toBeNull();
  });

  it("never shows this device's own call", () => {
    load(layout(group('g1', 'w1'), 'g1', ws('w1', [settings])));
    render(<PaneTree ws={null} navSlot={false} />);
    act(() => void seedCall('c1', { surfaceId: 'test-self', surfaceKind: 'web' }));
    expect(screen.queryByTestId('remote-call')).toBeNull();
  });
});

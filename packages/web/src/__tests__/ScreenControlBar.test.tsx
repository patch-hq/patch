// The chat's Screen control bar (spec/14 § Main chat panel — Screen control): shown only while a
// patch_screen_* call is running, naming the host and the action, with Watch and Stop.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScreenControlBar, latestScreenImage } from '../components/ScreenControlBar.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { api } from '../api/rest.js';

vi.mock('../api/rest.js', () => ({
  api: {
    stopComputerUse: vi.fn(async () => ({ hostId: 'd1', active: false, tabs: 0 })),
    computerUse: vi.fn(async () => ({ hosts: [] })),
    openScreenPermission: vi.fn(async () => ({ hostId: 'd1', name: null })),
  },
}));

const TOOL = (name: string) => `mcp__patch__${name}`;
const call = (callId: string, tool: string, toolArgs: unknown = {}) => ({
  kind: 'tool_call',
  callId,
  tool: TOOL(tool),
  toolArgs,
  startedAt: Date.now() - 3_000,
});
const result = (callId: string, toolResult: unknown) => ({
  kind: 'tool_result',
  callId,
  toolResult,
});
const shot = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };

function seed(timeline: unknown[], state = 'running') {
  useChatStore.setState({
    chats: { c1: { chatId: 'c1', hostId: 'd1', chatStatus: { state, since: 0 } } } as never,
    timelines: { c1: timeline } as never,
  });
  usePresenceStore.setState((s) => ({
    hosts: { ...s.hosts, d1: { registeredName: 'Studio Mac' } as never },
  }));
}

function renderBar() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ScreenControlBar chatId="c1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('ScreenControlBar', () => {
  it('is absent when no screen call is running, and for a status check', () => {
    seed([call('a', 'patch_screen_mouse', { action: 'click' }), result('a', [shot])]);
    renderBar();
    expect(screen.queryByTestId('screen-control-bar')).toBeNull();
    cleanup();
    seed([call('b', 'patch_screen_status')]);
    renderBar();
    expect(screen.queryByTestId('screen-control-bar')).toBeNull();
  });

  it('is absent once the turn is no longer running, even with the call left open', () => {
    seed([call('a', 'patch_screen_type', { text: 'hi' })], 'idle');
    renderBar();
    expect(screen.queryByTestId('screen-control-bar')).toBeNull();
    cleanup();
    seed([call('a', 'patch_screen_type', { text: 'hi' })], 'waiting_for_user');
    renderBar();
    expect(screen.queryByTestId('screen-control-bar')).toBeNull();
  });

  it('names the action and the host, and Stop stops that host', async () => {
    seed([call('a', 'patch_screen_keys', { keys: ['cmd+s'] })]);
    renderBar();
    expect(screen.getByTestId('screen-control-status')).toHaveTextContent(
      'Agent driving · Pressing cmd+s',
    );
    expect(screen.getByTestId('screen-control-bar')).toHaveTextContent('Studio Mac');
    fireEvent.click(screen.getByTestId('screen-control-stop'));
    await waitFor(() => expect(api.stopComputerUse).toHaveBeenCalledWith('d1'));
  });

  it('Watch shows the latest screenshot, and is off until there is one', () => {
    seed([call('a', 'patch_screen_type', { text: 'hi' })]);
    renderBar();
    expect(screen.getByTestId('screen-control-watch')).toBeDisabled();
    cleanup();
    seed([
      call('a', 'patch_screen_screenshot'),
      result('a', [shot]),
      call('b', 'patch_screen_mouse', { action: 'click', x: 1, y: 2 }),
    ]);
    renderBar();
    fireEvent.click(screen.getByTestId('screen-control-watch'));
    expect(screen.getByAltText("The agent's latest screenshot")).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA',
    );
  });

  it('latestScreenImage ignores images from other tools', () => {
    const timeline = [call('x', 'patch_browser_screenshot'), result('x', [shot])] as never;
    expect(latestScreenImage(timeline, 'c1')).toBeNull();
  });

  it('says what the person has to do while a call waits on a system permission', async () => {
    vi.mocked(api.computerUse).mockResolvedValue({
      hosts: [
        {
          hostId: 'd1',
          name: 'Studio Mac',
          screen: {
            platform: 'darwin',
            mode: 'enabled',
            reach: 'none',
            active: true,
            chatId: 'c1',
            actionLabel: 'Waiting for System & App Protection Override',
            blocked: {
              permission: 'accessibility',
              label: 'System & App Protection Override',
              canOpenSettings: true,
            },
          },
        },
      ],
    });
    seed([call('a', 'patch_screen_open', { app: 'Google Chrome' })]);
    renderBar();
    await waitFor(() =>
      expect(screen.getByTestId('screen-control-status').textContent).toContain(
        'Waiting for you · Turn on Patch Host in Privacy & Security → System & App Protection Override',
      ),
    );
    fireEvent.click(screen.getByTestId('screen-control-open-again'));
    await waitFor(() => expect(api.openScreenPermission).toHaveBeenCalledWith('d1'));
  });
});

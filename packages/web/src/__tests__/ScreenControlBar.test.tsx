// The chat's Screen control bar (spec/14 § Main chat panel — Screen control): it draws the host's
// screen session and nothing else, and its buttons send the drive event.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ScreenSessionView } from '@patch/wire';
import { ScreenControlBar, latestScreenImage } from '../components/ScreenControlBar.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { api } from '../api/rest.js';

const sent = vi.hoisted(() => vi.fn());
vi.mock('../lib/browserView.js', () => ({ sendBrowser: sent }));
vi.mock('../api/rest.js', () => ({
  api: {
    stopComputerUse: vi.fn(),
    openScreenPermission: vi.fn(async () => ({ hostId: 'd1', name: null })),
  },
}));

const TOOL = (name: string) => `mcp__patch__${name}`;
const call = (callId: string, tool: string) => ({ kind: 'tool_call', callId, tool: TOOL(tool) });
const result = (callId: string, toolResult: unknown) => ({
  kind: 'tool_result',
  callId,
  toolResult,
});
const shot = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
const BLOCKED = {
  permission: 'accessibility',
  label: 'Accessibility',
  canOpenSettings: true,
} as const;

function seed(
  session: ScreenSessionView | null | undefined,
  timeline: unknown[] = [],
  online = true,
) {
  useChatStore.setState({
    chats: { c1: { chatId: 'c1', hostId: 'd1', screen: session } } as never,
    timelines: { c1: timeline } as never,
  });
  usePresenceStore.setState((s) => ({
    hosts: { ...s.hosts, d1: { registeredName: 'Studio Mac', online } as never },
  }));
}

const renderBar = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScreenControlBar chatId="c1" />
    </QueryClientProvider>,
  );

const drive = (action: string) =>
  expect(sent).toHaveBeenCalledWith({ type: 'patch.screen_control.drive', chatId: 'c1', action });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('ScreenControlBar', () => {
  it('is absent with no session, an unreported one, or an offline host', () => {
    for (const [session, online] of [
      [null, true],
      [undefined, true],
      [{ driver: 'agent', since: Date.now() } as const, false],
    ] as const) {
      seed(session, [], online);
      renderBar();
      expect(screen.queryByTestId('screen-control-bar')).toBeNull();
      cleanup();
    }
  });

  it('shows the agent driving, between actions too, and Take over and Stop send their events', () => {
    seed({ driver: 'agent', since: Date.now() - 3_000, action: 'Clicking' });
    renderBar();
    expect(screen.getByTestId('screen-control-status')).toHaveTextContent(
      'Agent driving · Clicking',
    );
    expect(screen.getByTestId('screen-control-bar')).toHaveTextContent('Studio Mac');
    fireEvent.click(screen.getByTestId('screen-control-take-over'));
    drive('take-over');
    fireEvent.click(screen.getByTestId('screen-control-stop'));
    drive('stop');
    expect(api.stopComputerUse).not.toHaveBeenCalled();
  });

  it('shows the person in control, with Hand back', () => {
    seed({ driver: 'user', since: Date.now() });
    renderBar();
    expect(screen.getByTestId('screen-control-status')).toHaveTextContent(
      'You have control · Agent paused',
    );
    expect(screen.queryByTestId('screen-control-take-over')).toBeNull();
    fireEvent.click(screen.getByTestId('screen-control-hand-back'));
    drive('hand-back');
  });

  it('says what the person has to do while a call waits on a permission, and can open it again', async () => {
    seed({ driver: 'agent', since: Date.now(), waitingFor: BLOCKED });
    renderBar();
    expect(screen.getByTestId('screen-control-status').textContent).toContain(
      'Waiting for you · Turn on Patch Host in Privacy & Security → Accessibility',
    );
    expect(screen.queryByTestId('screen-control-take-over')).toBeNull();
    fireEvent.click(screen.getByTestId('screen-control-open-again'));
    await waitFor(() => expect(api.openScreenPermission).toHaveBeenCalledWith('d1'));
    fireEvent.click(screen.getByTestId('screen-control-stop'));
    drive('stop');
  });

  it('Watch shows the latest screenshot, and is off until there is one', () => {
    seed({ driver: 'agent', since: Date.now() });
    renderBar();
    expect(screen.getByTestId('screen-control-watch')).toBeDisabled();
    cleanup();
    seed({ driver: 'agent', since: Date.now() }, [
      call('a', 'patch_screen_screenshot'),
      result('a', [shot]),
    ]);
    renderBar();
    fireEvent.click(screen.getByTestId('screen-control-watch'));
    expect(screen.getByAltText("The agent's latest screenshot")).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA',
    );
  });

  it('an open Watch picture closes with its session and does not open again by itself', () => {
    const session = { driver: 'agent', since: Date.now() } as const;
    const pictures = [call('a', 'patch_screen_screenshot'), result('a', [shot])];
    seed(session, pictures);
    renderBar();
    fireEvent.click(screen.getByTestId('screen-control-watch'));
    expect(screen.getByAltText("The agent's latest screenshot")).toBeTruthy();
    act(() => seed(null, pictures));
    act(() => seed(session, pictures));
    expect(screen.getByTestId('screen-control-bar')).toBeTruthy();
    expect(screen.queryByAltText("The agent's latest screenshot")).toBeNull();
  });

  it('latestScreenImage ignores images from other tools', () => {
    const timeline = [call('x', 'patch_browser_screenshot'), result('x', [shot])] as never;
    expect(latestScreenImage(timeline, 'c1')).toBeNull();
  });
});

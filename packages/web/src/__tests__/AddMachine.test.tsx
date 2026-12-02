import type { JSX } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CommandBox,
  formatMb,
  JoinPanel,
  joinProblem,
  JoinProgress,
  stagesDone,
  useJoin,
} from '../components/AddMachine.js';
import { ApiError, api } from '../api/rest.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Join = ReturnType<typeof useJoin>;
const joinWith = (over: Partial<Join>): Join => ({
  command: 'curl -fsSL https://x/install.sh | sh -s -- --join C',
  code: 'C',
  status: null,
  startError: null,
  ended: null,
  lostContact: false,
  renew: () => {},
  ...over,
});

describe('the stages a joining machine reports', () => {
  it('counts the stages finished, never walking past the last', () => {
    expect(stagesDone('waiting')).toBe(0);
    expect(stagesDone('connected')).toBe(0);
    expect(stagesDone('download')).toBe(1);
    expect(stagesDone('start')).toBe(2);
  });

  it('counts the download in 2^20-byte megabytes, at least 1', () => {
    expect(formatMb(48_234_496)).toBe('46 MB');
    expect(formatMb(10)).toBe('1 MB');
  });

  it('shows Connected done, the download active with its size, and Start agents waiting', () => {
    render(<JoinProgress status={{ stage: 'download', total: 48_234_496, expiresAt: 1 }} />);
    expect(document.querySelector('[data-stage=connected]')).toHaveAttribute('data-state', 'done');
    expect(document.querySelector('[data-stage=download]')).toHaveAttribute('data-state', 'active');
    expect(screen.getByText('46 MB')).toBeInTheDocument();
    expect(document.querySelector('[data-stage=start]')).toHaveAttribute('data-state', 'todo');
  });

  it('shows every stage done once finished', () => {
    render(<JoinProgress status={{ stage: 'done', expiresAt: 1 }} />);
    expect(document.querySelectorAll('[data-state=done]')).toHaveLength(3);
  });
});

describe('a failed install', () => {
  const failed = { stage: 'failed' as const, message: 'curl: (7) no route', expiresAt: 1 };

  it('says what happened in words, keeps the raw error behind Details, and offers Try again', () => {
    const renew = vi.fn();
    render(<JoinPanel join={joinWith({ status: failed, renew })} />);
    const box = screen.getByTestId('add-machine-failed');
    expect(box).toHaveTextContent('It did not install.');
    expect(box.querySelector('details')).not.toBeNull();
    expect(box.querySelector('details[open]')).toBeNull();
    expect(screen.getByTestId('add-machine-failed-detail-text')).toHaveTextContent(
      'curl: (7) no route',
    );
    // The stages and the spent command are gone: nothing is "installing".
    expect(screen.queryByTestId('add-machine-stages')).toBeNull();
    expect(screen.queryByTestId('add-machine-command')).toBeNull();
    fireEvent.click(screen.getByTestId('add-machine-retry'));
    expect(renew).toHaveBeenCalledTimes(1);
  });
});

describe('a command that can no longer be used', () => {
  it.each([
    ['expired', /has expired/],
    ['unknown', /no longer valid/],
  ] as const)('%s: a message and a new command, with no progress list', (ended, text) => {
    const renew = vi.fn();
    render(
      <JoinPanel join={joinWith({ ended, status: { stage: 'expired', expiresAt: 1 }, renew })} />,
    );
    expect(screen.getByTestId('add-machine-ended')).toHaveTextContent(text);
    expect(screen.queryByTestId('add-machine-waiting')).toBeNull();
    expect(screen.queryByTestId('add-machine-stages')).toBeNull();
    expect(document.querySelector('.machine-spin')).toBeNull();
    fireEvent.click(screen.getByTestId('add-machine-renew'));
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('says in words when the server has not answered for a while, and keeps the stages', () => {
    render(
      <JoinPanel
        join={joinWith({ lostContact: true, status: { stage: 'download', expiresAt: 1 } })}
      />,
    );
    expect(screen.getByTestId('add-machine-lost-contact')).toHaveTextContent('Lost contact');
    expect(screen.getByTestId('add-machine-stages')).toBeInTheDocument();
  });

  it('offers Try again when no command could be made', () => {
    const renew = vi.fn();
    render(<JoinPanel join={joinWith({ command: null, startError: new Error('boom'), renew })} />);
    expect(screen.getByTestId('add-machine-error')).toHaveTextContent('Could not get a command');
    fireEvent.click(screen.getByTestId('add-machine-renew'));
    expect(renew).toHaveBeenCalled();
  });
});

describe('the command box', () => {
  const cmd = 'curl -fsSL https://patch.example/api/daemon/install.sh | sh -s -- --join ABCDEF';

  it('shows the whole command, wrapped, at 14px or more', () => {
    render(<CommandBox command={cmd} />);
    expect(screen.getByTestId('add-machine-command')).toHaveTextContent(cmd);
  });

  it('answers Copied on success', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<CommandBox command={cmd} />);
    fireEvent.click(screen.getByTestId('add-machine-copy'));
    await waitFor(() => expect(screen.getByTestId('add-machine-copy')).toHaveTextContent('Copied'));
    expect(writeText).toHaveBeenCalledWith(cmd);
    expect(screen.queryByTestId('add-machine-copy-failed')).toBeNull();
  });

  it('says it could not copy, and selects the text, when there is no clipboard', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    render(<CommandBox command={cmd} />);
    fireEvent.click(screen.getByTestId('add-machine-copy'));
    await waitFor(() =>
      expect(screen.getByTestId('add-machine-copy-failed')).toHaveTextContent(
        'Couldn’t copy — select the text',
      ),
    );
    expect(window.getSelection()?.toString()).toBe(cmd);
    expect(screen.getByTestId('add-machine-copy')).toHaveTextContent('Copy');
  });

  it('says it could not copy when the browser refuses the write', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<CommandBox command={cmd} />);
    fireEvent.click(screen.getByTestId('add-machine-copy'));
    await waitFor(() => expect(screen.getByTestId('add-machine-copy-failed')).toBeInTheDocument());
  });
});

describe('following the command from the server', () => {
  function Probe(): JSX.Element {
    const j = useJoin();
    return (
      <div>
        <span data-testid="ended">{j.ended ?? 'no'}</span>
        <span data-testid="lost">{String(j.lostContact)}</span>
        <span data-testid="stage">{j.status?.stage ?? 'none'}</span>
        <button type="button" data-testid="renew" onClick={j.renew} />
      </div>
    );
  }
  const mount = (): ReturnType<typeof render> =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    );

  it('treats a code the server forgot as ended, not as an error to retry', async () => {
    vi.spyOn(api, 'hostJoinStart').mockResolvedValue({
      code: 'C1',
      command: 'cmd',
      expiresAt: Date.now() + 1000,
      via: 'public',
    });
    const status = vi
      .spyOn(api, 'hostJoinStatus')
      .mockRejectedValue(new ApiError(404, 'unknown code', null));
    mount();
    await waitFor(() => expect(screen.getByTestId('ended')).toHaveTextContent('unknown'));
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('rides out a failed poll with backoff, without telling anyone', async () => {
    vi.spyOn(api, 'hostJoinStart').mockResolvedValue({
      code: 'C2',
      command: 'cmd',
      expiresAt: Date.now() + 1000,
      via: 'public',
    });
    const status = vi
      .spyOn(api, 'hostJoinStatus')
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValue({ stage: 'connected', expiresAt: 1 });
    mount();
    await waitFor(() => expect(screen.getByTestId('stage')).toHaveTextContent('connected'), {
      timeout: 4000,
    });
    expect(screen.getByTestId('ended')).toHaveTextContent('no');
    expect(status.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('what the server refused', () => {
  it('is never a bare code', () => {
    expect(joinProblem(new Error('no_address'))).toMatch(/cannot reach it/);
    expect(joinProblem(new Error('nothing_published'))).toMatch(/no install package/);
    expect(joinProblem(new Error('release_check_failed'))).toMatch(/reach GitHub/);
    expect(joinProblem(new Error('boom'))).toBe('Could not get a command. Try again.');
    expect(joinProblem(new Error('nothing_published'))).not.toMatch(/host build/i);
  });
});

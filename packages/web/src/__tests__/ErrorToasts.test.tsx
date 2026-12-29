import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import { ErrorToasts } from '../components/ErrorToasts.js';
import { TOAST_TTL_MS } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { testTitle } from './helpers/errorTitle.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useUiStore.getState().clearToasts();
});

const push = (fn: () => void): void => {
  act(fn);
};

describe('ErrorToasts', () => {
  it('renders nothing when there are no toasts', () => {
    const { container } = render(<ErrorToasts />);
    expect(container.firstChild).toBeNull();
  });

  it('an error is an alert with a bold title, a detail line and a × — no Retry without a retry', () => {
    render(<ErrorToasts />);
    push(() =>
      useUiStore.getState().pushError(testTitle('Host offline'), { detail: 'dev-host stopped' }),
    );
    const toast = screen.getByRole('alert');
    expect(toast.querySelector('b.t-title')?.textContent).toBe('Host offline');
    expect(screen.getByTestId('toast-detail').textContent).toBe('dev-host stopped');
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.getByLabelText('Dismiss')).toBeTruthy();
  });

  it('renders an info toast as a status and an ok toast as a status', () => {
    render(<ErrorToasts />);
    push(() => {
      useUiStore.getState().pushNotice('Already sent');
      useUiStore.getState().pushOk('Copied');
    });
    const levels = screen.getAllByRole('status').map((e) => e.getAttribute('data-level'));
    expect(levels).toEqual(['info', 'ok']);
  });

  it('a success has no ×; info and error do', () => {
    render(<ErrorToasts />);
    push(() => {
      useUiStore.getState().pushOk('Copied');
      useUiStore.getState().pushNotice('Already sent');
      useUiStore.getState().pushError(testTitle('Couldn’t save'));
    });
    const [ok, info, error] = screen.getAllByTestId('toast');
    expect(ok!.querySelector('.t-x')).toBeNull();
    expect(info!.querySelector('.t-x')).not.toBeNull();
    expect(error!.querySelector('.t-x')).not.toBeNull();
  });

  // A notice about something on ANOTHER view needs a way through to it.
  it('shows a named action that runs it and dismisses the toast', () => {
    const run = vi.fn();
    render(<ErrorToasts />);
    push(() => useUiStore.getState().pushNotice('Batch ready', { label: 'Review', run }));
    const action = screen.getByTestId('error-toast-action');
    expect(action.textContent).toBe('Review');
    fireEvent.click(action);
    expect(run).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('a retry is drawn as the action, labelled Retry', () => {
    const retry = vi.fn();
    render(<ErrorToasts />);
    push(() => useUiStore.getState().pushError(testTitle('Host offline'), { retry: retry }));
    fireEvent.click(screen.getByText('Retry'));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('× removes just that toast', () => {
    render(<ErrorToasts />);
    push(() => {
      useUiStore.getState().pushError(testTitle('a'));
      useUiStore.getState().pushError(testTitle('b'));
    });
    fireEvent.click(screen.getAllByLabelText('Dismiss')[0]!);
    expect(useUiStore.getState().errors.map((e) => e.message)).toEqual(['b']);
  });

  it('does not dedupe two errors that differ only in their detail', () => {
    useUiStore.getState().pushError(testTitle('Couldn’t start the chat'), { detail: 'HTTP 500' });
    useUiStore.getState().pushError(testTitle('Couldn’t start the chat'), { detail: 'HTTP 502' });
    expect(useUiStore.getState().errors).toHaveLength(2);
  });

  it('an error persists until dismissed', () => {
    vi.useFakeTimers();
    render(<ErrorToasts />);
    push(() => useUiStore.getState().pushError(testTitle('Host offline')));
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('info and ok toasts leave by themselves after about 4 seconds', () => {
    vi.useFakeTimers();
    render(<ErrorToasts />);
    push(() => {
      useUiStore.getState().pushNotice('Already sent');
      useUiStore.getState().pushOk('Copied');
    });
    act(() => vi.advanceTimersByTime(TOAST_TTL_MS - 1));
    expect(useUiStore.getState().errors).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('hovering holds an auto-dismissing toast; leaving resumes what was left of its clock', () => {
    vi.useFakeTimers();
    render(<ErrorToasts />);
    push(() => useUiStore.getState().pushNotice('Already sent'));
    const toast = screen.getByTestId('toast');
    act(() => vi.advanceTimersByTime(3000));
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(60_000));
    expect(useUiStore.getState().errors).toHaveLength(1);
    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(999));
    expect(useUiStore.getState().errors).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('shows at most three, the newest; older ones wait behind', () => {
    render(<ErrorToasts />);
    push(() => {
      for (const t of ['one', 'two', 'three', 'four'])
        useUiStore.getState().pushError(testTitle(t));
    });
    expect(
      screen.getAllByTestId('toast').map((e) => e.querySelector('.t-title')?.textContent),
    ).toEqual(['two', 'three', 'four']);
    fireEvent.click(screen.getAllByLabelText('Dismiss')[2]!);
    expect(screen.getAllByTestId('toast')).toHaveLength(3);
    expect(screen.getAllByTestId('toast')[0]!.textContent).toContain('one');
  });

  it('a route change clears info and ok toasts but keeps errors', () => {
    useUiStore.getState().pushError(testTitle('Host offline'));
    useUiStore.getState().pushNotice('Already sent');
    useUiStore.getState().pushOk('Copied');
    useUiStore.getState().clearTransientToasts();
    expect(useUiStore.getState().errors.map((e) => e.message)).toEqual(['Host offline']);
  });

  it('the notice for a replaced draft keeps all of its text, says Put back not Retry, stays until dismissed, and puts the text back', () => {
    vi.useFakeTimers();
    render(<ErrorToasts />);
    const long = 'a long draft that was replaced by a newer edit. '.repeat(40).trim();
    const putBack = vi.fn();
    push(() =>
      useUiStore.getState().pushError(testTitle('Draft replaced by a newer edit'), {
        detail: long,
        action: { label: 'Put back', run: putBack },
      }),
    );
    act(() => void vi.advanceTimersByTime(TOAST_TTL_MS * 20));
    // Still there, with every word of it in the page (a click opens what the six lines cut).
    expect(screen.getByTestId('toast-detail').textContent).toBe(long);
    expect(screen.getByTestId('toast-detail').getAttribute('data-open')).toBe('false');
    fireEvent.click(screen.getByTestId('toast-detail'));
    expect(screen.getByTestId('toast-detail').getAttribute('data-open')).toBe('true');
    expect(screen.queryByText('Retry')).toBeNull();
    fireEvent.click(screen.getByText('Put back'));
    expect(putBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toast')).toBeNull();
  });
});

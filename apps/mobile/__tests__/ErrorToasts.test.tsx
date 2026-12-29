// ErrorToasts — the app's ONLY surface for queued errors. Before it existed every `pushError` went nowhere, so a
// failed attachment upload just blinked the send button and did nothing. These pin: toasts render with their level,
// title, detail and action; × dismisses; an error persists; the others auto-expire (held while touched); a success has
// no ×; at most three show; an empty queue renders nothing.

import React from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  renderRN,
  actSync,
  hasText,
  findHost,
  findAllHost,
  byTestId,
  queryHost,
} from './testUtils/render';
import { ErrorToasts } from '../src/components/ErrorToasts';
import { ApiError, TOAST_TTL_MS } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { testTitle } from './helpers/errorTitle';

// Every mounted toast list stays subscribed to the store, so a renderer left alive by one test would schedule its
// own auto-dismiss timer during the next. Track and unmount them.
const mounted: ReactTestRenderer[] = [];
function render(): ReactTestRenderer {
  const r = renderRN(<ErrorToasts />);
  mounted.push(r);
  return r;
}
const press = (r: ReactTestRenderer, id: string): void =>
  actSync(() => {
    (findHost(r.root, byTestId(id)).props['onPress'] as () => void)();
  });

afterEach(() => {
  actSync(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
  useUiStore.setState({ errors: [] });
  vi.useRealTimers();
});

describe('ErrorToasts', () => {
  it('renders nothing with an empty queue', () => {
    const r = render();
    expect(r.toJSON()).toBeNull();
  });

  it('renders a title and a detail line for each toast', () => {
    const r = render();
    actSync(() => {
      useUiStore.getState().pushError(testTitle('Upload failed'), { detail: 'EACCES' });
      useUiStore.getState().pushError(testTitle('Skills unavailable'));
    });
    expect(hasText(r.root, 'Upload failed')).toBe(true);
    expect(hasText(r.root, 'EACCES')).toBe(true);
    expect(hasText(r.root, 'Skills unavailable')).toBe(true);
    expect(findAllHost(r.root, byTestId('toast-detail'))).toHaveLength(1);
  });

  it('a long detail shows six lines and opens in full on a tap', () => {
    const r = render();
    actSync(() => {
      useUiStore
        .getState()
        .pushError(testTitle('Versions out of step'), { detail: 'x'.repeat(300) });
    });
    const lines = (): unknown => findHost(r.root, byTestId('toast-detail')).props['numberOfLines'];
    expect(lines()).toBe(6);
    press(r, 'toast-body');
    expect(lines()).toBeUndefined();
    press(r, 'toast-body');
    expect(lines()).toBe(6);
  });

  it('draws the level icon', () => {
    const r = render();
    actSync(() => {
      useUiStore.getState().pushError(testTitle('a'));
      useUiStore.getState().pushNotice('b');
      useUiStore.getState().pushOk('c');
    });
    expect(queryHost(r.root, byTestId('toast-icon-error'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('toast-icon-info'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('toast-icon-ok'))).not.toBeNull();
  });

  it('× dismisses just that toast; a success has none', () => {
    const r = render();
    actSync(() => {
      useUiStore.getState().pushError(testTitle('boom'));
      useUiStore.getState().pushOk('Copied');
    });
    expect(findAllHost(r.root, byTestId('toast-dismiss'))).toHaveLength(1);
    press(r, 'toast-dismiss');
    expect(useUiStore.getState().errors.map((e) => e.message)).toEqual(['Copied']);
    expect(queryHost(r.root, byTestId('toast-dismiss'))).toBeNull();
  });

  it('an action runs and dismisses the toast', () => {
    const run = vi.fn();
    const r = render();
    actSync(() => {
      useUiStore.getState().pushInvitation('Voice needs setup', { label: 'Set up', run });
    });
    press(r, 'toast-action');
    expect(run).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('an error persists until dismissed', () => {
    vi.useFakeTimers();
    render();
    actSync(() => {
      useUiStore.getState().pushError(testTitle('Host offline'));
    });
    actSync(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('info and ok toasts leave by themselves after about 4 seconds', () => {
    vi.useFakeTimers();
    render();
    actSync(() => {
      useUiStore.getState().pushNotice('Already sent');
      useUiStore.getState().pushOk('Copied');
    });
    actSync(() => {
      vi.advanceTimersByTime(TOAST_TTL_MS - 1);
    });
    expect(useUiStore.getState().errors).toHaveLength(2);
    actSync(() => {
      vi.advanceTimersByTime(1);
    });
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('a finger on a toast holds its clock; lifting resumes what was left', () => {
    vi.useFakeTimers();
    const r = render();
    actSync(() => {
      useUiStore.getState().pushNotice('Already sent');
    });
    const id = useUiStore.getState().errors[0]!.id;
    const toast = findHost(r.root, byTestId(`toast-${id}`));
    actSync(() => {
      vi.advanceTimersByTime(3000);
    });
    actSync(() => {
      (toast.props['onTouchStart'] as () => void)();
    });
    actSync(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(useUiStore.getState().errors).toHaveLength(1);
    actSync(() => {
      (toast.props['onTouchEnd'] as () => void)();
    });
    actSync(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useUiStore.getState().errors).toHaveLength(0);
  });

  it('shows at most three, the newest', () => {
    const r = render();
    actSync(() => {
      for (const t of ['one', 'two', 'three', 'four'])
        useUiStore.getState().pushError(testTitle(t));
    });
    expect(hasText(r.root, 'one')).toBe(false);
    expect(findAllHost(r.root, byTestId('toast-title')).map((n) => n.props.children)).toEqual([
      'two',
      'three',
      'four',
    ]);
  });

  it('clears its timers on unmount', () => {
    vi.useFakeTimers();
    const r = render();
    actSync(() => {
      useUiStore.getState().pushOk('Copied');
    });
    actSync(() => {
      r.unmount();
    });
    actSync(() => {
      vi.advanceTimersByTime(TOAST_TTL_MS * 2);
    });
    // The store is untouched — the unmounted component's timer did not fire.
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('raises no toast for a host that is away: that is a state, not a failure', () => {
    const away = new ApiError(409, 'Mac is offline', {
      error: 'host_offline',
      message: 'Mac is offline',
    });
    useUiStore.getState().pushError(testTitle('Editor failed'), { detail: away });
    expect(useUiStore.getState().errors).toHaveLength(0);
    useUiStore.getState().pushError(testTitle('Editor failed'), {
      detail: new ApiError(500, 'boom', { error: 'internal' }),
    });
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('a replaced-draft notice keeps its long text, says Put back, runs it, and stays until then', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const r = render();
    const long = 'their words '.repeat(60).trim();
    actSync(() => {
      useUiStore.getState().pushError(testTitle('Draft replaced by a newer edit'), {
        detail: long,
        action: { label: 'Put back', run },
      });
    });
    actSync(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(hasText(r.root, long)).toBe(true);
    expect(hasText(r.root, 'Put back')).toBe(true);
    expect(hasText(r.root, 'Retry')).toBe(false);
    press(r, 'toast-action');
    expect(run).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().errors).toHaveLength(0);
  });
});

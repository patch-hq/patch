// Tests for OfflineLine and ColumnDivider.
import { usePresenceStore } from '@patch/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { act } from 'react';
import { openPath } from '../lib/open.js';
import { OfflineLine } from '../components/OfflineLine.js';
import { ColumnDivider } from '../components/ColumnDivider.js';

afterEach(() => {
  cleanup();
  usePresenceStore.setState({
    connection: 'offline',
    hostOnline: false,
    accountId: null,
    surfaceId: null,
    hosts: {},
    everConnected: false,
    hostsSeeded: false,
    restarting: null,
    hasInternet: true,
    dialFailed: false,
  });
});

vi.mock('../lib/open.js', () => ({ openPath: vi.fn() }));

describe('OfflineLine', () => {
  it('shows nothing while connected', () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { container } = render(<OfflineLine />);
    expect(container.firstChild).toBeNull();
  });

  it('shows nothing on the first connect of a launch', () => {
    usePresenceStore.setState({ connection: 'connecting' });
    const { container } = render(<OfflineLine />);
    expect(container.firstChild).toBeNull();
  });

  it('says Offline when the link is down and the device has no internet, with nothing to press', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      hasInternet: false,
    });
    render(<OfflineLine />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Offline');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens the connection page from Can’t reach Patch, and from nothing else', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      dialFailed: true,
    });
    const { rerender } = render(<OfflineLine />);
    fireEvent.click(screen.getByTestId('offline-diagnose'));
    expect(openPath).toHaveBeenCalledWith('/settings/server');

    usePresenceStore.setState({ hasInternet: false });
    rerender(<OfflineLine />);
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();

    usePresenceStore.setState({ hasInternet: true, restarting: { version: null, at: 1 } });
    rerender(<OfflineLine />);
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();
    expect(screen.getByTestId('offline-line').textContent).toBe('Restarting');
  });

  it('says nothing while a redial is in flight and none has failed', () => {
    usePresenceStore.setState({ connection: 'reconnecting', everConnected: true });
    const { container } = render(<OfflineLine />);
    expect(container.firstChild).toBeNull();
  });

  it('says it cannot reach Patch when the device is online but the dial failed', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      dialFailed: true,
    });
    render(<OfflineLine />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Can’t reach Patch');
  });

  it('reads a server restart on the same line', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      restarting: { version: null, at: 1 },
    });
    render(<OfflineLine />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Restarting');
  });
});

describe('ColumnDivider', () => {
  function setPointerCaptureShim(el: HTMLElement): void {
    // jsdom doesn't implement pointer capture.
    (el as unknown as { setPointerCapture: (id: number) => void }).setPointerCapture = vi.fn();
    (el as unknown as { releasePointerCapture: (id: number) => void }).releasePointerCapture =
      vi.fn();
  }

  it('grows width on drag right for a left-side column', () => {
    const onResize = vi.fn();
    render(<ColumnDivider side="left" width={200} onResize={onResize} testId="div-left" />);
    const el = screen.getByTestId('div-left');
    setPointerCaptureShim(el);

    act(() => {
      el.dispatchEvent(
        new window.PointerEvent('pointerdown', { clientX: 100, pointerId: 1, bubbles: true }),
      );
    });
    act(() => {
      window.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 150, pointerId: 1 }));
    });
    expect(onResize).toHaveBeenCalledWith(250);

    act(() => {
      window.dispatchEvent(new window.PointerEvent('pointerup', { clientX: 150, pointerId: 1 }));
    });
    // After pointerup, further moves should not call onResize again.
    onResize.mockClear();
    act(() => {
      window.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 200, pointerId: 1 }));
    });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('shrinks width on drag right for a right-side column', () => {
    const onResize = vi.fn();
    render(<ColumnDivider side="right" width={300} onResize={onResize} testId="div-right" />);
    const el = screen.getByTestId('div-right');
    setPointerCaptureShim(el);

    act(() => {
      el.dispatchEvent(
        new window.PointerEvent('pointerdown', { clientX: 100, pointerId: 2, bubbles: true }),
      );
    });
    act(() => {
      window.dispatchEvent(new window.PointerEvent('pointermove', { clientX: 150, pointerId: 2 }));
    });
    expect(onResize).toHaveBeenCalledWith(250);

    act(() => {
      window.dispatchEvent(new window.PointerEvent('pointerup', { clientX: 150, pointerId: 2 }));
    });
  });

  it('has separator role and orientation', () => {
    render(<ColumnDivider side="left" width={100} onResize={() => {}} />);
    const el = screen.getByRole('separator');
    expect(el.getAttribute('aria-orientation')).toBe('vertical');
  });
});

describe('the device network fact', () => {
  it('follows the browser going offline and online', async () => {
    const { createWebConnection } = await import('../connection/index.js');
    createWebConnection();
    window.dispatchEvent(new Event('offline'));
    expect(usePresenceStore.getState().hasInternet).toBe(false);
    window.dispatchEvent(new Event('online'));
    expect(usePresenceStore.getState().hasInternet).toBe(true);
  });
});

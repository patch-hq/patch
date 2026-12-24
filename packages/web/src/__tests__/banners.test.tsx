// Tests for OfflineLine and ColumnDivider.
import { newRow, useChatStore, usePresenceStore } from '@patch/client';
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
    updating: false,
    hasInternet: true,
    dialFailed: false,
  });
});

vi.mock('../lib/open.js', () => ({ openPath: vi.fn() }));

describe('OfflineLine', () => {
  it('shows nothing while connected', () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { container } = render(<OfflineLine chatId={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows nothing on the first connect of a launch', () => {
    usePresenceStore.setState({ connection: 'connecting' });
    const { container } = render(<OfflineLine chatId={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('says Offline when the link is down and the device has no internet, with nothing to press', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      hasInternet: false,
    });
    render(<OfflineLine chatId={null} />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Offline');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens the connection page from Can’t reach Patch, and from nothing else', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      dialFailed: true,
    });
    const { rerender } = render(<OfflineLine chatId={null} />);
    fireEvent.click(screen.getByTestId('offline-diagnose'));
    expect(openPath).toHaveBeenCalledWith('/settings/server');

    usePresenceStore.setState({ hasInternet: false });
    rerender(<OfflineLine chatId={null} />);
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();

    usePresenceStore.setState({ hasInternet: true, updating: true });
    rerender(<OfflineLine chatId={null} />);
    expect(screen.queryByTestId('offline-diagnose')).toBeNull();
    expect(screen.getByTestId('offline-line').textContent).toBe('Updating');
  });

  it('says nothing while a redial is in flight and none has failed', () => {
    usePresenceStore.setState({ connection: 'reconnecting', everConnected: true });
    const { container } = render(<OfflineLine chatId={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('says it cannot reach Patch when the device is online but the dial failed', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      dialFailed: true,
    });
    render(<OfflineLine chatId={null} />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Can’t reach Patch');
  });

  it('reads a server restart on the same line', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      everConnected: true,
      updating: true,
    });
    render(<OfflineLine chatId={null} />);
    expect(screen.getByTestId('offline-line').textContent).toBe('Updating');
  });

  describe('the open chat', () => {
    const away = (chatStatus: object): void =>
      useChatStore.setState({
        chats: { c1: { ...newRow('c1', 'h1', '/p'), chatStatus: chatStatus as never } },
      });

    it('names an offline host with when it was last seen', () => {
      usePresenceStore.setState({ connection: 'connected' });
      away({ state: 'host_offline', since: 0, away: 'offline', awaySince: 0, hostName: 'Mac' });
      render(<OfflineLine chatId="c1" />);
      expect(screen.getByTestId('offline-line').textContent).toMatch(
        /^Mac is offline\. Last seen /,
      );
    });

    it('says Updating for a host that is restarting, naming no host', () => {
      usePresenceStore.setState({ connection: 'connected' });
      away({
        state: 'host_restarting',
        since: 0,
        away: 'restarting',
        awaySince: 0,
        hostName: 'Mac',
      });
      render(<OfflineLine chatId="c1" />);
      expect(screen.getByTestId('offline-line').textContent).toBe('Updating');
    });

    it('lets a link that is down win over the chat’s host', () => {
      usePresenceStore.setState({
        connection: 'reconnecting',
        everConnected: true,
        hasInternet: false,
      });
      away({ state: 'host_offline', since: 0, away: 'offline', awaySince: 0, hostName: 'Mac' });
      render(<OfflineLine chatId="c1" />);
      expect(screen.getByTestId('offline-line').textContent).toBe('Offline');
    });

    it('says nothing for a chat with no row', () => {
      usePresenceStore.setState({ connection: 'connected' });
      const { container } = render(<OfflineLine chatId="draft-1" />);
      expect(container.firstChild).toBeNull();
    });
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

// Settings → Connection while the link is down (spec/12 § Reachability).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { usePresenceStore } from '@patch/client';
import { ConnectionRows } from '../routes/settings/ConnectionRows.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  usePresenceStore.setState({ connection: 'connecting', hosts: {}, hasInternet: true });
});

describe('ConnectionRows', () => {
  it('with the link down but the device online, shows the device working and why the server is not', async () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      hosts: {
        h: { hostId: 'h', online: true, lastSeenAt: 5, host: { hostName: 'Laptop' } } as never,
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 502 })),
    );
    render(<ConnectionRows />);
    await waitFor(() => expect(screen.getByTestId('reach-server')).toBeTruthy());
    expect(screen.getByTestId('reach-phone').textContent).toContain('Reachable');
    expect(screen.getByTestId('reach-server').textContent).toContain(
      'the proxy in front of Patch says the server is down (HTTP 502)',
    );
    expect(screen.getByTestId('reach-h').textContent).toContain('Last seen');
  });

  it('says Offline and probes nothing when the device has no internet', async () => {
    usePresenceStore.setState({ connection: 'reconnecting', hasInternet: false });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<ConnectionRows />);
    await waitFor(() => expect(screen.getByTestId('reach-offline')).toBeTruthy());
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('checks again when the device loses its internet, with the link still reading up', async () => {
    usePresenceStore.setState({ connection: 'connected', hasInternet: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    render(<ConnectionRows />);
    await waitFor(() => expect(screen.getByTestId('reach-server')).toBeTruthy());
    act(() => usePresenceStore.getState().setHasInternet(false));
    await waitFor(() => expect(screen.getByTestId('reach-offline')).toBeTruthy());
  });

  it('a server probe still out when the device goes offline does not overwrite Offline', async () => {
    usePresenceStore.setState({ connection: 'connected', hasInternet: true });
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    render(<ConnectionRows />);
    act(() => usePresenceStore.getState().setHasInternet(false));
    await waitFor(() => expect(screen.getByTestId('reach-offline')).toBeTruthy());
    await act(async () => answer(new Response(null, { status: 200 })));
    expect(screen.getByTestId('reach-offline')).toBeTruthy();
  });
});

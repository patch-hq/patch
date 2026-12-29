import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { HostNotRespondingBanner } from '../components/HostNotRespondingBanner.js';
import * as desktopBridge from '../lib/desktopBridge.js';
import { clearHosts, reportHost } from './presenceHelpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  clearHosts();
});

function withHost(responding: boolean, restart = vi.fn(() => Promise.resolve())) {
  let push: (r: boolean) => void = () => {};
  vi.spyOn(desktopBridge, 'getDesktopBridge').mockReturnValue({
    localHost: {
      status: () => Promise.resolve({ installed: true, hostId: 'H1' }),
      restart,
      responding: () => Promise.resolve(responding),
      onRespondingChange: (cb: (r: boolean) => void) => {
        push = cb;
        return () => {};
      },
    },
  } as unknown as ReturnType<typeof desktopBridge.getDesktopBridge>);
  return { restart, push: (r: boolean) => act(() => push(r)) };
}

describe('HostNotRespondingBanner', () => {
  it('is absent while the host answers', async () => {
    withHost(true);
    const { container } = render(<HostNotRespondingBanner />);
    await act(() => Promise.resolve());
    expect(container).toBeEmptyDOMElement();
  });

  it('says so when the host stops answering, and restarts only on the click', async () => {
    const { restart, push } = withHost(true);
    render(<HostNotRespondingBanner />);
    await act(() => Promise.resolve());
    push(false);
    expect(await screen.findByText('Host not responding')).toBeInTheDocument();
    expect(restart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('host-not-responding-restart'));
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
  });

  it('names the host on this computer, not another one', async () => {
    reportHost('H1', { hostName: 'Studio Mac' });
    reportHost('H2', { hostName: 'Home server' });
    withHost(false);
    render(<HostNotRespondingBanner />);
    expect(await screen.findByText('Studio Mac not responding')).toBeInTheDocument();
  });

  it('goes away when the host answers again', async () => {
    const { push } = withHost(false);
    const { container } = render(<HostNotRespondingBanner />);
    await screen.findByText('Host not responding');
    push(true);
    expect(container).toBeEmptyDOMElement();
  });

  it('is absent outside the desktop app', () => {
    vi.spyOn(desktopBridge, 'getDesktopBridge').mockReturnValue(undefined);
    const { container } = render(<HostNotRespondingBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('HostNotRespondingBanner on a shell without the responding methods', () => {
  it('renders nothing instead of throwing', () => {
    vi.spyOn(desktopBridge, 'getDesktopBridge').mockReturnValue({
      localHost: { status: () => Promise.resolve({ installed: true, hostId: 'h' }) },
    } as unknown as ReturnType<typeof desktopBridge.getDesktopBridge>);
    expect(() => render(<HostNotRespondingBanner />)).not.toThrow();
    expect(screen.queryByTestId('host-not-responding-banner')).toBeNull();
  });
});

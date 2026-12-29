import { newRow, useChatStore, usePresenceStore } from '@patch/client';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { HostStrainBanner } from '../components/HostStrainBanner.js';

afterEach(() => {
  cleanup();
  usePresenceStore.setState({ hosts: {} });
  useChatStore.setState({ chats: {} });
});

function setup(strain: unknown, hostName = 'Netcup') {
  useChatStore.setState({ chats: { c1: newRow('c1', 'h1', '/p') } });
  usePresenceStore.setState({
    hosts: { h1: { host: { hostName, strain } } } as never,
  });
}

describe('HostStrainBanner', () => {
  it('shows nothing when the host is not short of anything', () => {
    setup(undefined);
    const { container } = render(<HostStrainBanner chatId="c1" />);
    expect(container.firstChild).toBeNull();
  });

  it('names the host and what it is short of', () => {
    setup([
      { resource: 'disk', usedPercent: 94 },
      { resource: 'memory', usedPercent: 91 },
    ]);
    render(<HostStrainBanner chatId="c1" />);
    const el = screen.getByTestId('host-strain-banner');
    expect(el.textContent).toBe(
      'Netcup is low on disk space and memory. Disk 94% used. Memory 91% used.',
    );
    expect(el.getAttribute('data-critical')).toBe('false');
    expect(el.className).toContain('banner-warn');
  });

  it('reads as danger and says messages wait when memory is critical', () => {
    setup([{ resource: 'memory', usedPercent: 98, critical: true }]);
    render(<HostStrainBanner chatId="c1" />);
    const el = screen.getByTestId('host-strain-banner');
    expect(el.className).toContain('banner-danger');
    expect(el.textContent).toContain('New messages wait');
  });

  it('shows nothing with no chat open', () => {
    setup([{ resource: 'disk', usedPercent: 94 }]);
    const { container } = render(<HostStrainBanner chatId={null} />);
    expect(container.firstChild).toBeNull();
  });
});

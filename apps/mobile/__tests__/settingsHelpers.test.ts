// The pure helpers behind Settings: usage wording and the host-scoped send guard every Settings edit goes through.

process.env.TZ = 'UTC';

import { lastFailure } from './helpers/errorTitle';
import { usePresenceStore } from '@patch/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { formatReadAt, formatReset } from '../src/lib/usage';
import { agoLabel, hostLabel, sendToHost } from '../src/components/settings/hostSend';
import { __clearLastAlert } from './stubs/react-native';
import { reportHost, resetHosts } from './testUtils/settingsFixtures';

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));

describe('usage wording', () => {
  const now = Date.UTC(2026, 8, 24, 10, 0); // Thu 24 Sep 2026 10:00 UTC

  it('names a reset by time today and by weekday otherwise', () => {
    expect(formatReset(Date.UTC(2026, 8, 24, 13, 5), now)).toBe('13:05');
    expect(formatReset(Date.UTC(2026, 8, 26, 9, 0), now)).toBe('Sat 26 Sep 09:00');
  });

  it('says how old a reading is, and nothing when there is none', () => {
    expect(formatReadAt(undefined, now)).toBeNull();
    expect(formatReadAt(0, now)).toBeNull();
    expect(formatReadAt(now - 10_000, now)).toBe('read just now');
    expect(formatReadAt(now - 5 * 60_000, now)).toBe('read 5 min ago');
    expect(formatReadAt(now - 3 * 3_600_000, now)).toBe('read 3 h ago');
    expect(formatReadAt(now - 2 * 86_400_000, now)).toBe('read 2 d ago');
  });
});

describe('sendToHost', () => {
  beforeEach(() => {
    send.mockReset();
    __clearLastAlert();
    resetHosts();
    reportHost('d1', { hostName: 'laptop' });
  });

  it('sends to a reachable host', () => {
    expect(sendToHost('d1', { type: 'host.update', hostId: 'd1' }, 'Update')).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: 'host.update', hostId: 'd1' });
  });

  it('refuses when this phone has no server link, naming the link', () => {
    usePresenceStore.setState({ connection: 'offline' });
    expect(sendToHost('d1', { type: 'host.update', hostId: 'd1' }, 'Update')).toBe(false);
    expect(lastFailure()?.message).toMatch(/no link to the server \(offline\)/);
  });

  it('refuses an unknown host and names it by id', () => {
    expect(sendToHost('ghost', { type: 'host.update', hostId: 'ghost' }, 'Update')).toBe(false);
    expect(lastFailure()?.message).toBe('ghost is offline (last seen never), so nothing was sent.');
    expect(hostLabel('ghost')).toBe('ghost');
    expect(hostLabel('d1')).toBe('laptop');
  });

  it('labels a heartbeat age', () => {
    expect(agoLabel(null)).toBe('never');
    expect(agoLabel(1_000, 5_000)).toBe('4s ago');
    expect(agoLabel(0, 3_570_000)).toBe('1h ago'); // not "60m ago"
    expect(agoLabel(0, 180_000)).toBe('3m ago');
    expect(agoLabel(0, 7_200_000)).toBe('2h ago');
    expect(agoLabel(0, 47 * 3_600_000)).toBe('47h ago');
    expect(agoLabel(0, 4 * 86_400_000)).toBe('4d ago');
  });
});

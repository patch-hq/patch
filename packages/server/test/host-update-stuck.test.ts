// A stuck host update is told once, and again only after it has cleared (spec/09 § A host's update is stuck).

import { describe, it, expect, beforeEach } from 'vitest';
import pino from 'pino';
import type { HostInfoEvent, NotifyEvent } from '@patch/wire';
import { HostUpdateStuckNotifier } from '../src/host-update-stuck.js';
import { NotificationLog } from '../src/notifications/log.js';

const logger = pino({ level: 'silent' });

function report(patch: Partial<HostInfoEvent> = {}): HostInfoEvent {
  return {
    type: 'host.host',
    hostId: 'mac',
    hostName: 'Mac',
    hostVersion: '1.0.1',
    updateAvailable: true,
    ...patch,
  } as HostInfoEvent;
}
const stuck = { reason: 'call' as const, latestVersion: '1.0.9', since: 1 };

describe('HostUpdateStuckNotifier', () => {
  let log: NotificationLog;
  let sent: NotifyEvent[];
  let n: HostUpdateStuckNotifier;
  beforeEach(() => {
    log = new NotificationLog({ logger });
    sent = [];
    n = new HostUpdateStuckNotifier({
      log,
      notify: (e) => sent.push(e),
      hostName: (id) => (id === 'mac' ? 'Office Mac' : undefined),
    });
  });

  it('says nothing for a host that is not stuck', () => {
    n.observe(report());
    expect(sent).toEqual([]);
    expect(log.snapshot().items).toEqual([]);
  });

  it('notifies once with the host, versions and reason, deep linked to the host', () => {
    n.observe(report({ updateStuck: stuck }));
    n.observe(report({ updateStuck: stuck }));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: 'host-health',
      hostId: 'mac',
      message:
        'Office Mac can’t update to 1.0.9: still on 1.0.1, held by a call that has not ended',
    });
    expect(log.snapshot().items).toHaveLength(1);
    expect(log.snapshot().items[0]).toMatchObject({ hostId: 'mac' });
  });

  it('tells again when the cause changes, and after it has cleared', () => {
    n.observe(report({ updateStuck: stuck }));
    n.observe(
      report({
        updateStuck: { reason: 'install', latestVersion: '1.0.9', error: 'disk full', since: 2 },
      }),
    );
    expect(sent).toHaveLength(2);
    expect(sent[1]?.message).toContain('the installer failed: disk full');
    n.observe(report({ hostVersion: '1.0.9', updateAvailable: false }));
    n.observe(report({ updateStuck: stuck }));
    expect(sent).toHaveLength(3);
  });

  it('does not repeat itself when a restarted server hears the same stuck host again', () => {
    n.observe(report({ updateStuck: stuck }));
    const after = new HostUpdateStuckNotifier({
      log,
      notify: (e) => sent.push(e),
      hostName: () => 'Office Mac',
    });
    after.observe(report({ updateStuck: stuck }));
    expect(sent).toHaveLength(1);
  });

  it('ignores other events', () => {
    n.observe({ type: 'host.online', hostId: 'mac' } as never);
    expect(sent).toEqual([]);
  });
});

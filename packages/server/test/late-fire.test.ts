import { describe, it, expect } from 'vitest';
import pino from 'pino';
import { NotificationLog } from '../src/notifications/log.js';
import { hostOutageNotices } from '../src/jobs/host-outage.js';

describe('hostOutageNotices', () => {
  it('records silent bell entries for an outage and its end, and has no way to push', () => {
    const log = new NotificationLog({ logger: pino({ level: 'silent' }) });
    const notices = hostOutageNotices(log);
    notices.onLate({
      hostId: 'mac',
      jobNames: ['Morning bus', 'Culture week'],
      dueAt: Date.UTC(2026, 9, 28, 7, 0),
      due: '07:00 GMT',
    });
    notices.onHostBack('mac');
    const items = log.snapshot().items;
    expect(items.map((i) => i.importance)).toEqual(['silent', 'silent']);
    expect(items.map((i) => i.message).sort()).toEqual(
      [
        'Morning bus, Culture week has not run: host mac unreachable since 07:00 GMT. It will run when the host is back.',
        'host mac is reachable again.',
      ].sort(),
    );
  });
});

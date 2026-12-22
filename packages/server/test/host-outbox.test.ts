import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostOutbox, type OutEntry } from '../src/jobs/host-outbox.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let n = 0;
const entry = (over: Partial<OutEntry> = {}): OutEntry => {
  n += 1;
  return {
    filename: `e${n}.jsonl`,
    jobId: 'j1',
    fireId: `f${n}`,
    createdAt: 1000 + n,
    hostId: 'd1',
    chatId: 'c1',
    localId: `l${n}`,
    event: { type: 'chat.input', chatId: 'c1', message: 'hi', localId: `l${n}` },
    ...over,
  };
};

function setup(over: { capPerJob?: number; ackRetries?: number; maxUnackedPerHost?: number } = {}) {
  const link = new InProcessHostLink();
  const gaveUp: string[] = [];
  const resent: string[] = [];
  const outbox = new HostOutbox<OutEntry>({
    dir: join(mkdtempSync(join(tmpdir(), 'outbox-')), 'pending'),
    hostLink: link,
    logger: pino({ level: 'silent' }),
    nowMs: () => Date.now(),
    timeZone: () => 'UTC',
    ackTimeoutMs: 20,
    ackRetries: over.ackRetries ?? 1,
    ackRetryDelayMs: 5,
    maxUnackedPerHost: over.maxUnackedPerHost ?? 2,
    capPerJob: over.capPerJob ?? 2,
    lateAfterMs: 60_000,
    pump: () => undefined,
    resent: (e) => resent.push(e.localId),
    gaveUp: (_e, error) => gaveUp.push(error),
  });
  return { link, outbox, gaveUp, resent };
}

describe('HostOutbox', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps the newest entries of a job once past the cap, and says nothing of other jobs', () => {
    const { outbox } = setup({ capPerJob: 2 });
    const [a, b, c] = [entry(), entry(), entry()];
    for (const e of [a, b, c, entry({ jobId: 'other' })]) outbox.hold(e);
    expect(outbox.listForJob('j1').map((e) => e.fireId)).toEqual([b.fireId, c.fireId]);
    expect(outbox.listForJob('other')).toHaveLength(1);
  });

  it('releases a buffered entry only to a host that is online, and drops it from the buffer once sent', () => {
    const { outbox, link } = setup();
    outbox.hold(entry());
    outbox.hold(entry({ hostId: 'away' }));
    const sent: string[] = [];
    const flushed = outbox.flush(
      (e) => e,
      (e) => sent.push(e.fireId),
    );
    expect(flushed).toBe(1);
    expect(sent).toHaveLength(1);
    expect(outbox.list().map((e) => e.hostId)).toEqual(['away']);
    link.setStatus('offline');
    expect(
      outbox.flush(
        (e) => e,
        () => undefined,
      ),
    ).toBe(0);
  });

  it('sends an unanswered entry again, then gives up and says so, naming the host', async () => {
    const { outbox, gaveUp, resent } = setup({ ackRetries: 1 });
    const e = entry();
    outbox.await(e);
    await vi.waitFor(() => expect(resent).toEqual([e.localId]));
    expect(outbox.list()).toMatchObject([{ localId: e.localId, ackAttempt: 1 }]);
    outbox.await(outbox.list()[0] as OutEntry);
    await vi.waitFor(() => expect(gaveUp).toHaveLength(1));
    expect(gaveUp[0]).toContain('no answer from host d1');
  });

  it('holds an unanswered entry for a host that went away, rather than giving up on it', async () => {
    const { outbox, link, gaveUp, resent } = setup({ ackRetries: 0 });
    const e = entry({ hostId: 'gone' });
    outbox.await(e);
    await vi.waitFor(() => expect(resent).toEqual([e.localId]));
    expect(gaveUp).toEqual([]);
    expect(outbox.list()).toMatchObject([{ localId: e.localId }]);
    expect(link.isOnline('gone')).toBe(false);
  });

  it('gives a host room for only so many unanswered entries, and an answer takes one off', () => {
    const { outbox } = setup({ maxUnackedPerHost: 2 });
    const [a, b] = [entry(), entry()];
    outbox.await(a);
    expect(outbox.hasRoom('d1')).toBe(true);
    outbox.await(b);
    expect(outbox.hasRoom('d1')).toBe(false);
    expect(outbox.take('c1', a.localId)?.entry.fireId).toBe(a.fireId);
    expect(outbox.hasRoom('d1')).toBe(true);
    outbox.close();
  });
});

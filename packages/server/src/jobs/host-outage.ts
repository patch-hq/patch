// Fires waiting on a host that is away, and how late they are. An outage is
// announced once when its first fire is late and closed once when none is left;
// it goes to the bell and is never pushed, so nothing here takes a router.

import type { Logger } from 'pino';
import { spokenClock } from '@patch/wire';
import type { NotificationLog } from '../notifications/log.js';
import type { Deadlines } from './deadlines.js';
import type { LiveFire } from './fire.js';
import type { FireStore } from './fire-store.js';

/** A host whose buffered fires have waited past `lateAfterMs`: one outage, however many fires pile up behind it. */
export interface HostOutageInfo {
  hostId: string | null;
  /** The jobs with a fire waiting, each named once. */
  jobNames: string[];
  /** When the oldest waiting fire was due (ms epoch). */
  dueAt: number;
  /** `dueAt` told in the account's zone, zone named ("03:00 GMT"). */
  due: string;
}

export interface HostOutageOptions {
  logger: Logger;
  nowMs: () => number;
  timeZone: () => string;
  lateAfterMs: number;
  onLate?: ((info: HostOutageInfo) => void) | undefined;
  onHostBack?: ((hostId: string | null) => void) | undefined;
  store: FireStore;
  /** Holds the moment each host's next waiting fire turns late. */
  deadlines: Deadlines;
}

export class HostOutage {
  /** Hosts whose outage has been announced and not yet closed. */
  private readonly outages: Set<string | null>;

  constructor(private readonly o: HostOutageOptions) {
    this.outages = new Set(o.store.announcedHosts());
  }

  /** Announces the host's outage once its first fire is late, closes it when none is, and schedules the next look. */
  settle(hostId: string | null): void {
    if (!this.o.onLate) return;
    const { store, deadlines } = this.o;
    const cutoff = this.o.nowMs() - this.o.lateAfterMs;
    // What was late when the outage was announced is marked, so a restart does not announce it again.
    for (
      let u = store.unmarked.take(hostId, 1)[0];
      u && u[1].at < cutoff;
      u = store.unmarked.take(hostId, 1)[0]
    ) {
      const f = store.get(u[0]);
      if (f?.state === 'waiting_host') store.update(f, { lateNotified: true });
    }
    const dueAt = store.waiting.take(hostId, 1)[0]?.[1].at;
    const late = dueAt !== undefined && dueAt < cutoff;
    if (late && !this.outages.has(hostId)) {
      this.outages.add(hostId);
      this.o.onLate({
        hostId,
        jobNames: this.lateJobNames(hostId, cutoff),
        dueAt,
        due: this.dueText(dueAt),
      });
    } else if (!late && this.outages.delete(hostId)) {
      this.o.onHostBack?.(hostId);
    }
    const key = `late:${hostId ?? ''}`;
    const next = store.unmarked.take(hostId, 1)[0]?.[1];
    if (next) deadlines.set(key, next.at + this.o.lateAfterMs + 1);
    else deadlines.clear(key);
  }

  /** One name per job with a fire waiting on the host since before `cutoff`. */
  private lateJobNames(hostId: string | null, cutoff: number): string[] {
    const names = new Map<string, string>();
    for (const [id, item] of this.o.store.waiting.take(hostId)) {
      if (item.at >= cutoff) break;
      if (!names.has(item.jobId))
        names.set(
          item.jobId,
          (this.o.store.get(id) as LiveFire | undefined)?.jobName ?? item.jobId,
        );
    }
    return [...names.values()];
  }

  isLate(createdAt: number): boolean {
    return this.o.nowMs() - createdAt > this.o.lateAfterMs;
  }

  /** When something was due, in words, in the account's zone. */
  dueText(dueAt: number): string {
    try {
      return spokenClock(dueAt, this.o.nowMs(), this.o.timeZone());
    } catch (err) {
      this.o.logger.error({ err }, 'job-dispatcher: cannot tell when a late fire was due');
      return 'an unknown time (the account time zone is not set)';
    }
  }
}

export interface HostOutageNotices {
  onLate: (info: HostOutageInfo) => void;
  onHostBack: (hostId: string | null) => void;
}

export function hostOutageNotices(log: NotificationLog): HostOutageNotices {
  const host = (id: string | null) => `host ${id ?? 'unknown'}`;
  return {
    onLate: (info) => {
      log.add({
        message: `${info.jobNames.join(', ')} has not run: ${host(info.hostId)} unreachable since ${info.due}. It will run when the host is back.`,
        importance: 'silent',
      });
    },
    onHostBack: (hostId) => {
      log.add({ message: `${host(hostId)} is reachable again.`, importance: 'silent' });
    },
  };
}

// A host that fires have waited on for too long (spec/12 § Cron fires while a
// host is down). The fires never started, so the outage is recorded in the bell
// for whoever opens the app and is never pushed: the module takes no router on
// purpose. One entry when the outage is first late, one when it ends.

import type { NotificationLog } from '../notifications/log.js';
import type { HostOutageInfo } from './dispatcher.js';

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

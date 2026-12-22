import { type HostPresence, sinceLabel, platformLabel } from '@patch/client';

// How a host's machine reads in Settings → Hosts and in the Files host list.

/** `macOS · online` / `Linux · offline since 14:02` — a host row's second line. While this phone's own link
 * is down it knows nothing of the host: the row says when the server last reported it. */
export function hostSubtitle(h: HostPresence, linkDown: boolean, now: number = Date.now()): string {
  if (!h.host) return 'awaiting first report';
  const where = platformLabel(h.host.platform);
  if (linkDown) {
    return h.lastSeenAt === null ? where : `${where} · last seen ${sinceLabel(h.lastSeenAt, now)}`;
  }
  if (h.online) return `${where} · online`;
  return h.lastSeenAt === null
    ? `${where} · offline`
    : `${where} · offline since ${sinceLabel(h.lastSeenAt, now)}`;
}

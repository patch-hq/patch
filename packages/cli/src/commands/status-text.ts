// A chat's status in the words web and phone use (spec/05 § Chat status): the
// server's status goes through the one shared label helper, never printed raw.

import { chatStatusLabel } from '@patch/wire';
import type { HostSummary } from './hosts.js';
import type { getTransport } from './_common.js';

type Rest = Pick<ReturnType<typeof getTransport>, 'get'>;

export interface HostNames {
  (hostId: string | undefined): string;
}

/**
 * Host names from the registry, fetched only when a listed chat names its host in
 * its status ("Mac is offline"); a host the registry does not name shows by its id.
 */
export async function loadHostNames(
  t: Rest,
  chats: ReadonlyArray<{ chatStatus?: { state: string } | undefined }>,
): Promise<HostNames> {
  const needed = chats.some(
    (c) => c.chatStatus?.state === 'host_offline' || c.chatStatus?.state === 'host_restarting',
  );
  if (!needed) return (hostId) => hostId ?? '';
  const { hosts } = await t.get<{ hosts: HostSummary[] }>('/api/hosts');
  const names = new Map(hosts.map((h) => [h.hostId, h.hostName ?? h.hostId]));
  return (hostId) => (hostId === undefined ? '' : (names.get(hostId) ?? hostId));
}

/** The status's label where it has one (offline, updating, waiting, failed...), else its state. */
export function statusText(
  chatStatus: { state: string; reason?: string } | undefined,
  hostName: string,
): string {
  if (chatStatus === undefined) return '-';
  return chatStatusLabel(chatStatus, hostName)?.text ?? chatStatus.state;
}

// A chat's status in the words web and phone use (spec/05 § Chat status): the
// server's status goes through the one shared label helper, never printed raw.

import { chatStatusLabel } from '@patch/wire';

/** The status's label where it has one (offline, updating, waiting, failed...), else its state. */
export function statusText(
  chatStatus: { state: string; reason?: string; hostName?: string } | undefined,
): string {
  if (chatStatus === undefined) return '-';
  return chatStatusLabel(chatStatus)?.text ?? chatStatus.state;
}

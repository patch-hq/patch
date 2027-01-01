// A person's message starts a turn in a folder that holds config trust would load: ask once whether to trust it,
// and start the turn when it is answered (spec/04 § Folder trust). A message sent instead is "Not now", and runs.

import { randomUUID } from 'node:crypto';
import { cardOf } from '@patch/wire/access';
import type { ChatPermissions, PermissionsHost } from './open.js';

const NO_NAMES = { chat: () => undefined, computer: () => undefined, account: () => undefined };
const isFolderCard = ({
  request,
}: {
  request: { access?: { request: string } | undefined };
}): boolean => request.access?.request === 'folder.trust';

export async function askFolderTrust(
  open: ChatPermissions,
  host: Pick<PermissionsHost, 'folderTrust' | 'chatState' | 'turnControl'>,
  chatId: string,
): Promise<void> {
  const { folderTrust: trust } = host;
  const folder = host.chatState.get(chatId)?.folder;
  if (folder === undefined || !trust.isUntrusted(folder) || !trust.hasConfig(folder)) return;
  if (trust.wasAsked(folder)) return;
  if (open.requestsFor(chatId).some(isFolderCard)) {
    // Another message, sent instead of answering.
    trust.markAsked(folder);
    host.turnControl.releaseForMessage(chatId);
    return;
  }
  const answer = await open.raise(chatId, {
    requestId: randomUUID(),
    tool: 'Trust this folder',
    args: { folder },
    description: folder,
    access: cardOf([{ request: 'folder.trust', subject: {} }], NO_NAMES),
    transient: true,
  });
  // A stop is not an answer: the folder is asked about again.
  if (answer.by === 'cancelled' && !trust.wasAsked(folder)) return;
  trust.markAsked(folder);
  if (answer.approve) trust.trust(folder);
}

// Handing out what a file holds, to a person's screen or to a website: how it is looked up for that, and
// whose leave it needs.

import { ArtifactNotFoundError, type PinnedFile } from '../chatFiles.js';
import type { Daemon } from '../chatRunner.js';
import { Refusal, refuse } from './errors.js';

/** A missing file is a 404 under the tool's own code, naming the absolute path looked at; any other trouble reading it is the caller's input. */
const fileFailure = (notFoundCode: string, err: unknown): Refusal => {
  if (err instanceof Refusal) return err;
  return err instanceof ArtifactNotFoundError
    ? new Refusal(404, { error: notFoundCode, message: `no file at ${err.message}` })
    : refuse(400, 'invalid_input', err);
};

/** Runs `read`, answering its trouble with `fileFailure`. */
export const reading = <T>(notFoundCode: string, read: () => T): T => {
  try {
    return read();
  } catch (err) {
    throw fileFailure(notFoundCode, err);
  }
};

export const handingOut = (daemon: Pick<Daemon, 'chatFileRoots' | 'hostId'>) => ({
  fileRoots: (chatId: string) => {
    const roots = daemon.chatFileRoots(chatId);
    if (!roots) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return roots;
  },

  /** One that is not the chat's own needs a person's leave, to be read or written. */
  toShow: ({
    own,
    realPath,
    dev,
    ino,
    op = 'read',
  }: Pick<PinnedFile, 'own' | 'realPath'> & Partial<PinnedFile> & { op?: 'read' | 'write' }) => ({
    uses: own
      ? []
      : [
          {
            request: op === 'write' ? ('file.write' as const) : ('file.read' as const),
            subject: { computer: daemon.hostId, path: realPath },
          },
        ],
    file: { realPath, dev, ino },
  }),
});

import { statSync } from 'node:fs';
import type { ChatErrorCode, WireEvent } from '@patch/wire';
import { chatErrorFrame } from './chatCommands.js';
import { expandHome } from '../expandHome.js';
import type { FolderRegistry } from '../folders.js';
import type { HostStateStore } from '../hostState.js';

/** Where the result of an operation is announced: one server peer, or every surface. */
export type Announce = (event: WireEvent) => void;

/** Tells the asking surface a host operation was refused; the frame has no chat, so the error rides the placeholder id surfaces already ignore for chat state. */
export function refuseHostOp(
  sender: Announce,
  logger: { warn: (obj: object, msg: string) => void },
  frameType: string,
  code: ChatErrorCode,
  message: string,
): void {
  logger.warn({ frameType }, message);
  sender(chatErrorFrame('pending-spawn', code, message));
}

/** A refused host operation, with the wire error code the link reports it under. */
export class HostOpError extends Error {
  constructor(
    readonly code: 'folder_invalid',
    message: string,
  ) {
    super(message);
  }
}

/** What adding a root does beyond registering it: the link verifies and persists, control only registers. */
export interface FolderPolicy {
  verifyDirectory: boolean;
  persist: boolean;
}
export const LINK_FOLDER_POLICY: FolderPolicy = { verifyDirectory: true, persist: true };
export const LOCAL_FOLDER_POLICY: FolderPolicy = { verifyDirectory: false, persist: false };

export interface HostOpsDeps {
  hostId: string;
  folderRegistry: FolderRegistry;
  hostStateStore: Pick<HostStateStore, 'update'>;
  logger: { info: (obj: object, msg: string) => void };
}

/** The `host.*` operations shared by the link and control; refusals throw. */
export function createHostOps(deps: HostOpsDeps) {
  const { hostId, folderRegistry } = deps;
  const announceFolders = (announce: Announce): void =>
    announce({ type: 'folders.updated', hostId, ...folderRegistry.snapshot() });

  return {
    folders: {
      add(rawPath: string, announce: Announce, policy: FolderPolicy): void {
        const path = expandHome(rawPath);
        if (policy.verifyDirectory) {
          let isDir = false;
          try {
            isDir = statSync(path).isDirectory();
          } catch {
            isDir = false;
          }
          if (!isDir) {
            throw new HostOpError(
              'folder_invalid',
              `host.folder_add: no such directory on ${hostId}: ${path}`,
            );
          }
        }
        folderRegistry.register(path);
        deps.logger.info({ path }, 'project root added');
        if (policy.persist) deps.hostStateStore.update({ folderRoots: folderRegistry.roots() });
        announceFolders(announce);
      },
      /** False when the path was not a project root: nothing changed and nothing is announced. */
      remove(rawPath: string, announce: Announce, policy: FolderPolicy): boolean {
        const path = expandHome(rawPath);
        if (!folderRegistry.unregister(path)) return false;
        deps.logger.info({ path }, 'project root removed');
        if (policy.persist) deps.hostStateStore.update({ folderRoots: folderRegistry.roots() });
        announceFolders(announce);
        return true;
      },
    },
  };
}

export type HostOps = ReturnType<typeof createHostOps>;

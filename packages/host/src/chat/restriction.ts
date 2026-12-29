// What a run started by outside content is held to (spec/08 § Outside content).

import { join } from 'node:path';
import { providerDescriptor, providerForModel, type ChatInputSource } from '@patch/wire';
import { attachmentsDirFor } from '../chatMove.js';
import type { SdkPermissionMode } from '../chatState.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import { chatDirOf, patchHomeOf } from '../meta.js';
import type { ChatPart } from './context.js';

/** The whole definition of "restricted": a stricter level is a change here. */
export function restriction(mode: SdkPermissionMode): {
  permissionMode: SdkPermissionMode;
  /**
   * Whether a chat created by such a run loads what its folder supplies to run or allow things. What the run
   * changes of that in a folder is loaded by no other either, until a person trusts it (`folderConfig.ts`).
   */
  repoConfig: false;
} {
  return { permissionMode: mode === 'bypassPermissions' ? 'auto' : mode, repoConfig: false };
}

/**
 * The only folders of the Patch home a chat may name while it is restricted: what its folder's chats were sent, what its
 * agent keeps for it, and its own folder where that is in there. Undefined while it is not restricted.
 */
export function restrictedPatchHome(
  host: ChatPart<'permissionMode'>,
  chatId: string,
  restricted = host.permissionMode.restrictedNow(chatId),
): string[] | undefined {
  if (!restricted) return undefined;
  const { folder } = host.chatState.require(chatId);
  const chatDir = chatDirOf(host.metaStore, chatId);
  const { restrictedConfig } = HARNESS_TRAITS[host.chatState.harnessOf(chatId)];
  return [
    attachmentsDirFor(join(patchHomeOf(host.metaStore), 'attachments'), folder),
    join(chatDir, 'repo-plugin'),
    ...(restrictedConfig?.reach(chatDir) ?? []),
    folder,
  ];
}

/**
 * Webhook text carries a mark; the server adds `access` only where a person granted it. A server
 * that says nothing gets the restriction.
 */
export function isRestrictedSource(source: ChatInputSource | undefined): boolean {
  if (source?.kind !== 'job') return false;
  return source.restricted === true || (source.mark !== undefined && source.access !== 'full');
}

/** Only Claude Code is known to run a folder without the folder's own settings. */
export function requireRepoConfigKeptOut(model: string | undefined): void {
  const provider = providerDescriptor(providerForModel(model));
  if (provider.runsWithoutFolderSettings) return;
  throw new Error(
    `${provider.label} cannot run a folder without the folder's own settings, so outside content cannot start a chat there. Give the job full access to allow it.`,
  );
}

// `patch_spawn`: ask the server to start a chat on the named host and wait for its answer (spec/03 § Cross-chat
// tools). The server routes it to that host, which may be this one. The asking and waiting is `ServerAsks`; the
// call is in `link/remoteHost.ts`.
//
// NO FALLBACK. Every outcome, including an expiry, is either the real chatId or a loud error naming the host: a
// tool that reported success for a chat that was never created would have the agent orchestrate one that does
// not exist.

import type { ChatErrorCode, PermissionMode } from '@patch/wire';
import { FolderNotFoundError } from './chat/errors.js';
import { NoModelCatalogueError } from './chat/errors.js';

/**
 * The wire code for a spawn this host could not perform, as sent back to the
 * host that asked. The distinctions matter to the caller's agent: a missing
 * folder is fixed by naming a different folder, a missing catalogue by naming a
 * model or connecting the credential on that host (spec/04 § Spawn). Folding
 * either into `sdk_error` would tell the agent to retry the same doomed call.
 */
export function describeSpawnFailure(err: unknown): { code: ChatErrorCode; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof FolderNotFoundError) return { code: 'folder_not_found', message };
  if (err instanceof NoModelCatalogueError) return { code: 'no_model_catalogue', message };
  return { code: 'sdk_error', message };
}

/** How long the calling host waits for the named host's answer. */
export const REMOTE_SPAWN_TIMEOUT_MS = 30_000;

export interface RemoteSpawnRequest {
  host: string;
  sourceChatId: string;
  folder: string;
  model?: string;
  prompt?: string;
  preferredAccountId?: string;
  name?: string;
  permissionMode?: PermissionMode;
  hidden?: boolean;
  goal?: string;
  /** The tools the asking chat has switched off: the chat it starts has them off too. */
  disabledTools?: string[];
  /** The asking chat is held to the restriction, so the chat it starts is too. */
  restricted?: true;
}

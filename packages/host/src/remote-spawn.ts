// `patch_spawn`: emit the request, wait for the named host's answer
// (spec/03 § Cross-chat tools). The server routes it to that host, which may be
// this one.
//
// "A tool result is part of a turn in progress, so it resolves rather than
// buffering the way `chat.input` does, and the agent decides what to do."
//
// NO FALLBACK. Every outcome here, including an expiry, is either the real
// chatId or a loud error naming the host: a tool that reported success for a
// chat that was never created would have the agent orchestrate one that does
// not exist.

import type {
  ApprovalRequired,
  ChatErrorCode,
  PermissionMode,
  SensitiveRefusal,
  WireEvent,
} from '@patch/wire';
import { RemoteSpawnError } from './control/errors.js';
import { FolderNotFoundError } from './chat/errors.js';
import { NoModelCatalogueError } from './chat/errors.js';
import { throwIfSensitive } from './permission/asking.js';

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

export interface RemoteSpawnCoordinator {
  /** Emit the request and resolve/reject on the named host's response. */
  spawn(req: RemoteSpawnRequest): Promise<{ chatId: string }>;
  /** Feed an inbound `patch.spawn.response` in. Unknown ids are reported, never swallowed. */
  resolve(event: {
    requestId: string;
    ok: boolean;
    chatId?: string;
    error?: { code: string; message: string };
    sensitive?: ApprovalRequired | SensitiveRefusal;
  }): void;
}

export function createRemoteSpawnCoordinator(deps: {
  emit: (event: WireEvent) => void;
  onUnknownResponse: (requestId: string) => void;
  timeoutMs?: number;
  /** Injectable so a test can assert correlation without racing the clock. */
  newRequestId?: () => string;
}): RemoteSpawnCoordinator {
  const timeoutMs = deps.timeoutMs ?? REMOTE_SPAWN_TIMEOUT_MS;
  const newRequestId =
    deps.newRequestId ??
    (() => `rspawn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  /** Each settles its spawn with the chat the thunk returns or the refusal it throws. */
  const waiters = new Map<string, (outcome: () => string) => void>();

  return {
    async spawn(req) {
      const requestId = newRequestId();
      return await new Promise<{ chatId: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(requestId);
          reject(
            new RemoteSpawnError(
              'sdk_error',
              `patch_spawn: host ${req.host} did not answer within ${Math.round(timeoutMs / 1000)}s; the chat may or may not have been created there`,
            ),
          );
        }, timeoutMs);
        timer.unref?.();
        waiters.set(requestId, (outcome) => {
          clearTimeout(timer);
          try {
            resolve({ chatId: outcome() });
          } catch (err) {
            reject(
              err instanceof RemoteSpawnError
                ? new RemoteSpawnError(
                    err.code,
                    `patch_spawn: host ${req.host} refused: ${err.message}`,
                  )
                : (err as Error),
            );
          }
        });
        deps.emit({
          type: 'patch.spawn',
          sourceChatId: req.sourceChatId,
          hostId: req.host,
          folder: req.folder,
          ...(req.model !== undefined ? { model: req.model } : {}),
          prompt: req.prompt ?? '',
          ...(req.preferredAccountId !== undefined
            ? { preferredAccountId: req.preferredAccountId }
            : {}),
          ...(req.name !== undefined ? { name: req.name } : {}),
          ...(req.permissionMode !== undefined ? { permissionMode: req.permissionMode } : {}),
          ...(req.hidden !== undefined ? { hidden: req.hidden } : {}),
          ...(req.goal !== undefined ? { goal: req.goal } : {}),
          ...(req.disabledTools !== undefined ? { disabledTools: req.disabledTools } : {}),
          ...(req.restricted ? { restricted: req.restricted } : {}),
          requestId,
        });
      });
    },

    resolve(event) {
      const waiter = waiters.get(event.requestId);
      if (!waiter) {
        deps.onUnknownResponse(event.requestId);
        return;
      }
      waiters.delete(event.requestId);
      waiter(() => {
        if (event.ok && event.chatId !== undefined) return event.chatId;
        throwIfSensitive(event.sensitive);
        throw new RemoteSpawnError(
          event.error?.code ?? 'sdk_error',
          event.error?.message ??
            (event.ok
              ? 'the host reported the spawn done without naming the chat'
              : 'the target host refused the spawn without a reason'),
        );
      });
    },
  };
}

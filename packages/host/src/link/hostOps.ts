import { statSync } from 'node:fs';
import { OUT_OF_BAND_SEQ, type WireEvent } from '@patch/wire';
import type { AcpRegistry } from '../acpRegistry.js';
import { ACP_BACKEND_ID } from '../acpRegistry.js';
import { CODEX_BACKEND_ID, type CodexAccounts } from '../codexAccounts.js';
import { CLAUDE_BACKEND_ID } from '../host.js';
import { deleteClaudeMemory, setClaudeMemory, writeClaudeSettingsJson } from '../claudeSettings.js';
import { expandHome } from '../expandHome.js';
import type { FolderRegistry } from '../folders.js';
import type { HostStateStore } from '../hostState.js';
import type { ModelCatalog } from '../modelCatalog.js';
import type { ModelEndpointRegistry } from '../modelEndpoints.js';

/** Where the result of an operation is announced: one server peer, or every surface. */
export type Announce = (event: WireEvent) => void;

/** Tells the asking surface a host operation was refused; the frame has no chat, so the error rides the placeholder id surfaces already ignore for chat state. */
export function refuseHostOp(
  sender: Announce,
  logger: { warn: (obj: object, msg: string) => void },
  frameType: string,
  code: string,
  message: string,
): void {
  logger.warn({ frameType }, message);
  sender({
    type: 'chat.error',
    chatId: 'pending-spawn',
    error: { code, message },
    seq: OUT_OF_BAND_SEQ,
  } as WireEvent);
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

/**
 * What adding a project root does beyond registering it. The link's callers
 * insist on a real directory and keep the roots across restarts; the local
 * control API registers only.
 */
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
  claudeHome: string;
  claudeProjectsRoot: string;
  claudeSettingsSnapshot: () => { settingsJson: string; memories: unknown[] };
  logger: { info: (obj: object, msg: string) => void };
}

type ModelSources = {
  catalog: ModelCatalog;
  codex: CodexAccounts;
  endpoints?: ModelEndpointRegistry | undefined;
  acp?: AcpRegistry | undefined;
};

/**
 * Every backend's model catalogue. A backend that fails is reported against
 * itself beside the models that did resolve; a failure is never papered over.
 */
export async function collectModels({ catalog, codex, endpoints, acp }: ModelSources): Promise<{
  models: { id: string; label: string; backend: string }[];
  errors: { backend: string; code: 'upstream'; message: string }[];
}> {
  const sources: Array<{ backend: string; load: Promise<{ id: string; label: string }[]> }> = [
    { backend: CLAUDE_BACKEND_ID, load: catalog.get().then((s) => s.models) },
    { backend: CODEX_BACKEND_ID, load: codex.models() },
    ...(endpoints?.list() ?? []).map((e) => ({
      backend: e.api === 'openai' ? CODEX_BACKEND_ID : CLAUDE_BACKEND_ID,
      load: endpoints!.models(e),
    })),
  ];
  const outcomes = await Promise.allSettled(sources.map((src) => src.load));
  const models: { id: string; label: string; backend: string }[] = [];
  const errors: { backend: string; code: 'upstream'; message: string }[] = [];
  outcomes.forEach((result, index) => {
    const backend = sources[index]!.backend;
    if (result.status === 'fulfilled') models.push(...result.value.map((m) => ({ ...m, backend })));
    else errors.push({ backend, code: 'upstream', message: String(result.reason) });
  });
  if (acp) {
    const offered = await acp.models();
    models.push(...offered.models.map((m) => ({ ...m, backend: ACP_BACKEND_ID })));
    for (const e of offered.errors)
      errors.push({ backend: ACP_BACKEND_ID, code: 'upstream', message: e.message });
  }
  return { models, errors };
}

/**
 * The `host.*` operations the server link and the local control API share:
 * each mutates, then announces the new state through the `announce` it is
 * given. Refusals throw: HostOpError, or the claudeSettings module's named errors.
 */
export function createHostOps(deps: HostOpsDeps) {
  const { hostId, folderRegistry, claudeHome, claudeProjectsRoot, claudeSettingsSnapshot } = deps;
  const announceFolders = (announce: Announce): void =>
    announce({ type: 'folders.updated', hostId, ...folderRegistry.snapshot() });
  const announceClaude = (announce: Announce): void =>
    announce({ type: 'claude_settings.updated', hostId, ...claudeSettingsSnapshot() } as WireEvent);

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
    claude: {
      setSettings(text: string, announce: Announce): void {
        writeClaudeSettingsJson(claudeHome, text);
        deps.logger.info({}, 'Claude Code settings.json edited');
        announceClaude(announce);
      },
      setMemory(project: string, file: string, body: string, announce: Announce): void {
        setClaudeMemory(claudeProjectsRoot, project, file, body);
        deps.logger.info({ project, file }, 'Claude Code memory entry edited');
        announceClaude(announce);
      },
      deleteMemory(project: string, file: string, announce: Announce): void {
        deleteClaudeMemory(claudeProjectsRoot, project, file);
        deps.logger.info({ project, file }, 'Claude Code memory entry deleted');
        announceClaude(announce);
      },
    },
  };
}

export type HostOps = ReturnType<typeof createHostOps>;

// The Manager folder is checked on the Manager's home host before it is saved
// (spec/06 § Manager prompt and folder), whoever saves it: web, phone or
// `patch settings set manager-folder`. A refusal names the host as the user
// named it.

import type { HostFilesClient } from './host-files-routes.js';
import {
  isManagerFolder,
  SettingsError,
  type SharedSettingsService,
} from './shared-settings/index.js';

export interface ManagerFolderCheckDeps {
  managerHostId: () => string | null | Promise<string | null>;
  hostName: (hostId: string) => string | undefined;
  isOnline: (hostId: string) => boolean;
  hostFiles: HostFilesClient;
}

export interface ManagerFolderProblem {
  status: number;
  message: string;
}

export type ManagerFolderCheck = (path: string) => Promise<ManagerFolderProblem | null>;

/** The one write of shared settings from a surface: a new Manager folder is checked before anything is saved. */
export async function applySettingsPatch(
  shared: SharedSettingsService,
  check: ManagerFolderCheck | undefined,
  patch: Parameters<SharedSettingsService['update']>[0],
) {
  const folder = patch.managerFolder;
  if (
    folder !== undefined &&
    folder !== '' &&
    isManagerFolder(folder) &&
    folder !== shared.current().managerFolder
  ) {
    if (!check) throw new SettingsError(503, 'manager_folder', 'Cannot check the folder');
    const problem = await check(folder);
    if (problem) throw new SettingsError(problem.status, 'manager_folder', problem.message);
  }
  return shared.update(patch);
}

/** Null when `path` is a folder on the Manager's home host; otherwise why it is refused. */
export async function managerFolderProblem(
  deps: ManagerFolderCheckDeps,
  path: string,
): Promise<ManagerFolderProblem | null> {
  const hostId = await deps.managerHostId();
  if (hostId === null) return { status: 409, message: 'The Manager has no home host yet' };
  const name = deps.hostName(hostId) ?? hostId;
  if (!deps.isOnline(hostId)) {
    return { status: 503, message: `Cannot check the folder: ${name} is offline` };
  }
  const res = await deps.hostFiles.request(hostId, 'manager-folder', {
    op: 'list',
    path,
    maxEntries: 1,
  });
  if (res === 'timeout') {
    return { status: 504, message: `Cannot check the folder: ${name} did not answer` };
  }
  if (res.ok) return null;
  const code = res.error?.code;
  if (code === 'not_found' || code === 'not_a_directory' || code === 'path_invalid') {
    return { status: 400, message: `${path} is not a folder on ${name}` };
  }
  return {
    status: 502,
    message: `Cannot check the folder on ${name}: ${res.error?.message ?? code ?? 'no reason given'}`,
  };
}

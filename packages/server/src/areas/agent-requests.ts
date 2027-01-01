import type { AddressBook } from '../jobs/webhook/addresses.js';
import type { HostFilesClient } from '../host-files-routes.js';
import type { ArtifactLibrary } from '../artifact-library.js';
import type { HooksInterface } from '../hooks/types.js';
import type { JobsInterface } from '../jobs/types.js';
import { alwaysAsksFor } from '../jobs/outside-access.js';
import { hideSecrets } from '../jobs/webhook/redact.js';
import type { RequestLog } from '../jobs/webhook/requests.js';
import type { MemoryStore } from '../memories.js';
import type { NewChatDraftStore } from '../new-chat-drafts.js';
import { agentJudge } from '../permissions/agent-requests.js';
import { use } from '../permissions/stance.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { DEFAULT_SETTINGS } from '../settings.js';
import { AGENT_FILES_PROTOCOL, BulkRequest, newChatMode } from '@patch/wire';
import { resolveTarget } from '../chat-bulk.js';
import type { CoreArea } from './core.js';
import type { PermissionsArea } from './permissions.js';

/** Opens the REST API to agents. Last, since a card names whatever a request is about, wherever it is kept. */
export function openToAgents(
  core: CoreArea,
  permissionsArea: PermissionsArea,
  kept: {
    checkRequired: () => boolean;
    settings: SharedSettingsService;
    jobs: JobsInterface & AddressBook;
    hooks: HooksInterface;
    memories: MemoryStore;
    templates: Pick<ArtifactLibrary, 'template'>;
    requestLog: RequestLog;
    newChatDrafts: NewChatDraftStore;
    hostFiles: HostFilesClient;
    signInLabel: (id: string) => string | undefined;
  },
): void {
  const { permissions } = permissionsArea;
  const {
    checkRequired,
    settings,
    jobs,
    hooks,
    memories,
    templates,
    requestLog,
    newChatDrafts,
    hostFiles,
    signInLabel,
  } = kept;
  const webhook = (id: string): string | undefined => jobs.getAddress(id)?.name;
  core.internalCallers.judge = agentJudge(
    permissions,
    {
      chat: (id) => core.chatState.open(id),
      job: (id) => jobs.get(id)?.name,
      webhook,
      webhookGroup: (id) => jobs.listGroups().find((g) => g.id === id)?.name,
      webhookOfRequest: (id) => {
        const request = requestLog.get(id);
        return request ? (webhook(request.addressId) ?? request.addressId) : undefined;
      },
      hideSecrets: (text) => hideSecrets(text, jobs.listAddresses()),
      hook: (id) => hooks.get(id)?.name,
      settings: settings.current,
      memory: (id) => memories.get(id)?.name,
      template: (id) => templates.template(id),
      device: (surfaceId) => core.registry.getSurface(surfaceId)?.label,
      signIn: signInLabel,
      account: settings.accountName,
      draft: (id) => newChatDrafts.list().find((d) => d.id === id),
      newChat: (named) => {
        const { permissionModeDefault, defaultModel } = settings.current();
        const model = named ?? defaultModel ?? DEFAULT_SETTINGS.defaultModel;
        return { model, usualMode: newChatMode(permissionModeDefault, model) };
      },
      file: async ({ from, hostId, op, path, to }) => {
        const { hostLink } = core;
        if (permissions.isOff()) {
          const off = permissions.refusal('sensitive_off', [use('file.read', undefined)]);
          return { status: 403, refusal: off };
        }
        const tooOld = (hostLink.protocolOf(hostId) ?? 0) < AGENT_FILES_PROTOCOL;
        if (hostLink.isOnline(hostId) && tooOld)
          return { status: 403, refusal: permissions.fileHostTooOld() };
        const named = {
          ...(path === undefined ? {} : { path }),
          ...(to === undefined ? {} : { to }),
        };
        const at = await hostFiles.ask(hostId, from, { op, forAgent: 'resolve', ...named });
        if ('refusal' in at) return at;
        if (at.path === undefined || (op === 'rename' && at.to === undefined))
          throw new Error(`${hostId} resolved ${op} to no path`);
        return { path: at.path, ...(at.to === undefined ? {} : { to: at.to }) };
      },
      bulkTargets: async (body) => {
        const parsed = BulkRequest.pick({ target: true }).safeParse(body);
        if (!parsed.success) return undefined;
        const found = await resolveTarget({ store: core.store }, parsed.data.target);
        return 'ids' in found ? found.ids : undefined;
      },
    },
    checkRequired,
  );
  permissionsArea.bindJobs(
    (jobId) => {
      if (!jobs.setOutsideAccess(jobId, 'granted'))
        throw new Error(`no job or subscription ${jobId}`);
    },
    alwaysAsksFor(() => settings.current().outsideContent, jobs, jobs.subscriptions),
  );
}

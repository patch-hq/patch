import type { AddressBook } from '../jobs/webhook/addresses.js';
import type { HooksInterface } from '../hooks/types.js';
import type { JobsInterface } from '../jobs/types.js';
import type { RequestLog } from '../jobs/webhook/requests.js';
import type { MemoryStore } from '../memories.js';
import type { NewChatDraftStore } from '../new-chat-drafts.js';
import { agentJudge } from '../permissions/agent-requests.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { DEFAULT_SETTINGS } from '../settings.js';
import { BulkRequest, newChatMode } from '@patch/wire';
import { resolveTarget } from '../chat-bulk.js';
import type { CoreArea } from './core.js';
import type { PermissionsArea } from './permissions.js';

/** Opens the REST API to agents. Last, since a card names whatever a request is about, wherever it is kept. */
export function openToAgents(
  core: CoreArea,
  { permissions }: PermissionsArea,
  kept: {
    settings: SharedSettingsService;
    jobs: JobsInterface & AddressBook;
    hooks: HooksInterface;
    memories: MemoryStore;
    requestLog: RequestLog;
    newChatDrafts: NewChatDraftStore;
    signInLabel: (id: string) => string | undefined;
  },
): void {
  const { settings, jobs, hooks, memories, requestLog, newChatDrafts, signInLabel } = kept;
  const webhook = (id: string): string | undefined => jobs.getAddress(id)?.name;
  core.internalCallers.judge = agentJudge(permissions, {
    chat: (id) => core.chatState.open(id),
    job: (id) => jobs.get(id)?.name,
    webhook,
    webhookGroup: (id) => jobs.listGroups().find((g) => g.id === id)?.name,
    webhookOfRequest: (id) => {
      const request = requestLog.get(id);
      return request ? (webhook(request.addressId) ?? request.addressId) : undefined;
    },
    hook: (id) => hooks.get(id)?.name,
    memory: (id) => memories.get(id)?.name,
    device: (surfaceId) => core.registry.getSurface(surfaceId)?.label,
    signIn: signInLabel,
    account: settings.accountName,
    draft: (id) => newChatDrafts.list().find((d) => d.id === id),
    newChatMode: (model) => {
      const { permissionModeDefault, defaultModel } = settings.current();
      return newChatMode(
        permissionModeDefault,
        model ?? defaultModel ?? DEFAULT_SETTINGS.defaultModel,
      );
    },
    bulkTargets: async (body) => {
      const parsed = BulkRequest.safeParse(body);
      if (!parsed.success) return undefined;
      const found = await resolveTarget({ store: core.store }, parsed.data.target);
      return 'ids' in found ? found.ids : undefined;
    },
  });
}

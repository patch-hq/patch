// What the host's model catalogue asks, per backend: Claude, Codex accounts,
// each model endpoint and each installed ACP agent. Built on every read, so an
// endpoint or agent that appears or goes shows up without anything telling the
// catalogue.

import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import { ACP_BACKEND_ID, type AcpRegistry } from './acpRegistry.js';
import { claudeModelSource } from './claudeModels.js';
import { CODEX_BACKEND_ID, type CodexAccounts } from './codexAccounts.js';
import { CLAUDE_BACKEND_ID } from './host.js';
import type { ModelSource } from './modelCatalog.js';
import type { ModelEndpointRegistry } from './modelEndpoints.js';

export interface HostModelSourceDeps {
  runOnAccountWithCredit: RunOnAccountWithCredit;
  claudeCredentialedIds: () => string[];
  codexAccounts: Pick<CodexAccounts, 'models' | 'modelsVersion'>;
  modelEndpoints: Pick<ModelEndpointRegistry, 'list' | 'models' | 'version'>;
  acpRegistry: Pick<AcpRegistry, 'installed' | 'agentModels' | 'probeKey'>;
}

export function hostModelSources(d: HostModelSourceDeps): () => ModelSource[] {
  return () => [
    claudeModelSource({
      backend: CLAUDE_BACKEND_ID,
      runOnAccountWithCredit: d.runOnAccountWithCredit,
      version: d.claudeCredentialedIds().join(','),
    }),
    {
      key: 'codex',
      backend: CODEX_BACKEND_ID,
      version: d.codexAccounts.modelsVersion(),
      load: () => d.codexAccounts.models(),
    },
    ...d.modelEndpoints.list().map((e) => ({
      key: `endpoint:${e.id}`,
      backend: e.api === 'openai' ? CODEX_BACKEND_ID : CLAUDE_BACKEND_ID,
      version: d.modelEndpoints.version(e),
      load: () => d.modelEndpoints.models(e),
    })),
    ...d.acpRegistry.installed().map((a) => ({
      key: `acp:${a.id}`,
      backend: ACP_BACKEND_ID,
      version: d.acpRegistry.probeKey(a),
      load: () => d.acpRegistry.agentModels(a),
    })),
  ];
}

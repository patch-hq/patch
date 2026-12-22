// The Claude source of the model catalogue: Anthropic's own list, read with the
// Claude Code OAuth credential the host holds (spec/10) so no surface holds a
// model API key. No baked-in list: a missing credential, a non-2xx or an empty
// list is an error, never an invented entry.

import { ANTHROPIC_API_VERSION, anthropicAuthHeaders } from '@patch/auth';
import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import { ModelSourceError, type ModelOption, type ModelSource } from './modelCatalog.js';

const MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';

interface AnthropicModel {
  id?: unknown;
  display_name?: unknown;
  created_at?: unknown;
}

export interface ClaudeModelSourceOptions {
  backend: string;
  /**
   * Runs the read on a connected account. The host passes an ungated runner:
   * listing models costs nothing, so a usage-limited account must not empty
   * the picker.
   */
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** Changes when the accounts that can be read from do. */
  version: string;
  fetchImpl?: typeof fetch;
}

export function claudeModelSource(o: ClaudeModelSourceOptions): ModelSource {
  const fetchImpl = o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return {
    key: 'claude',
    backend: o.backend,
    version: o.version,
    async load() {
      const models = await o.runOnAccountWithCredit('model catalogue', (token) =>
        fetchModels(fetchImpl, token),
      );
      if (models === null) {
        throw new ModelSourceError(
          'oauth_unavailable',
          'Claude OAuth unavailable for the model catalogue: no connected account has a usable credential',
        );
      }
      return models;
    },
  };
}

async function fetchModels(fetchImpl: typeof fetch, accessToken: string): Promise<ModelOption[]> {
  const res = await fetchImpl(MODELS_URL, {
    method: 'GET',
    headers: { ...anthropicAuthHeaders(accessToken), 'anthropic-version': ANTHROPIC_API_VERSION },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Anthropic /v1/models failed: HTTP ${res.status} ${body.slice(0, 200)}`);
  }
  const body = (await res.json()) as { data?: unknown };
  const raw = Array.isArray(body.data) ? (body.data as AnthropicModel[]) : [];
  const created = (m: AnthropicModel): number => {
    const t = typeof m.created_at === 'string' ? Date.parse(m.created_at) : Number.NaN;
    return Number.isNaN(t) ? 0 : t;
  };
  const models = raw
    .filter((m): m is AnthropicModel & { id: string } => typeof m.id === 'string' && m.id !== '')
    .sort((a, b) => created(b) - created(a))
    .map((m) => ({
      id: m.id,
      label: typeof m.display_name === 'string' && m.display_name !== '' ? m.display_name : m.id,
    }));
  if (models.length === 0) throw new Error('Anthropic /v1/models returned no models');
  return models;
}

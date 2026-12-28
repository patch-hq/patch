import {
  isReservedSpecialThread,
  providerDescriptor,
  providerForModel,
  type ProviderId,
} from '@patch/wire';
import type { ChatRow } from '../chat/row.js';
import type { ModelOption } from '../stores/modelCatalogStore.js';

/** How many models "Recent" offers. */
const RECENT = 3;

export interface ModelSection {
  key: 'recent' | ProviderId;
  label: string;
  models: ModelOption[];
}

/** `models` with `selected` appended when the list lacks it, so a retired or not-yet-listed choice stays visible and tickable. */
export function withSelected(
  models: readonly ModelOption[],
  selected: string | null,
): readonly ModelOption[] {
  return selected === null || selected === '' || models.some((m) => m.id === selected)
    ? models
    : [...models, { id: selected, label: selected }];
}

/**
 * What a model picker lists: "Recent" (models the user started chats on for
 * this host, newest first, never topped up, hidden while searching), then one
 * group per provider, newest model first. `query` filters by label or id.
 */
export function modelSections(
  models: readonly ModelOption[],
  chats: readonly ChatRow[],
  hostId: string,
  query: string,
): ModelSection[] {
  const needle = query.trim().toLowerCase();
  const matches = (m: ModelOption): boolean =>
    m.label.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle);
  const groups = new Map<ProviderId, ModelOption[]>();
  for (const m of models.filter(matches)) {
    const id = providerForModel(m.id);
    groups.set(id, [...(groups.get(id) ?? []), m]);
  }
  const providers = [...groups].map(
    ([key, list]): ModelSection => ({
      key,
      label: key === 'codex' ? 'ChatGPT' : providerDescriptor(key).label,
      models: list.sort(newestFirst),
    }),
  );
  const recents = needle === '' ? recent(models, chats, hostId) : [];
  return recents.length === 0
    ? providers
    : [{ key: 'recent', label: 'Recent', models: recents }, ...providers];
}

function recent(
  models: readonly ModelOption[],
  chats: readonly ChatRow[],
  hostId: string,
): ModelOption[] {
  const listed = new Map(models.map((m) => [m.id, m]));
  const picks = new Set<ModelOption>();
  const started = chats
    .filter(
      (c) =>
        c.hostId === hostId &&
        c.status !== 'deleted' &&
        c.jobId === null &&
        !isReservedSpecialThread(c.chatId),
    )
    .sort((a, b) => b.lastUserActivity - a.lastUserActivity);
  for (const c of started) {
    const m = c.model ? listed.get(c.model) : undefined;
    if (m) picks.add(m);
    if (picks.size === RECENT) break;
  }
  return [...picks];
}

/** "Opus 5.5" gives [5, 5]; a label with no number sorts after every numbered one. */
function versionOf(label: string): number[] {
  const m = /\d+(?:\.\d+)*/.exec(label);
  return m ? m[0].split('.').map(Number) : [];
}

function newestFirst(a: { label: string }, b: { label: string }): number {
  const x = versionOf(a.label);
  const y = versionOf(b.label);
  if (x.length === 0 || y.length === 0) return x.length === y.length ? 0 : x.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

import { isReservedSpecialThread, type ProviderId } from '@patch/wire';
import type { ChatRow } from '../chat/row.js';
import type { ModelOption } from '../stores/modelCatalogStore.js';
import { groupModelsByProvider } from './modelGroups.js';

/** How many models "Recent" offers. */
const RECENT = 3;

export interface ModelSection {
  key: 'recent' | ProviderId;
  label: string;
  models: ModelOption[];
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
  const groups = groupModelsByProvider(models.filter(matches)).map(
    (g): ModelSection => ({ key: g.providerId, label: g.label, models: g.models }),
  );
  const recents = needle === '' ? recent(models, chats, hostId) : [];
  return recents.length === 0
    ? groups
    : [{ key: 'recent', label: 'Recent', models: recents }, ...groups];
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

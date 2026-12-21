import { providerDescriptor, providerForModel, type ProviderId } from '@patch/wire';
import type { ModelOption } from '../stores/modelCatalogStore.js';

/** The catalogue grouped by provider, each group newest model first. */
export function groupModelsByProvider(models: readonly ModelOption[]): {
  providerId: ProviderId;
  label: string;
  models: ModelOption[];
}[] {
  const order: ProviderId[] = [];
  const byId = new Map<ProviderId, ModelOption[]>();
  for (const m of models) {
    const id = providerForModel(m.id);
    if (!byId.has(id)) {
      byId.set(id, []);
      order.push(id);
    }
    byId.get(id)!.push(m);
  }
  return order.map((id) => ({
    providerId: id,
    label: id === 'codex' ? 'ChatGPT' : providerDescriptor(id).label,
    models: [...byId.get(id)!].sort(newestFirst),
  }));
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

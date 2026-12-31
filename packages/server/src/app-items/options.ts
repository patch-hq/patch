// What an app can start a chat with (spec/01 § App items): the hosts with their folders, and the models they offer.

import type { AppOptions } from '@patch/wire';
import type { FolderRegistry } from '../folder-registry.js';
import type { HostLink } from '../host-link.js';
import type { ModelCatalogues } from '../model-catalogues.js';
import type { Registry } from '../registry.js';

export interface OptionsDeps {
  registry: Pick<Registry, 'listedHostIds' | 'hostLabel'>;
  hostLink: Pick<HostLink, 'isOnline'>;
  folders: Pick<FolderRegistry, 'forHost'>;
  modelCatalogues: Pick<ModelCatalogues, 'read'>;
}

export async function startOptions(o: OptionsDeps): Promise<AppOptions> {
  const ids = o.registry.listedHostIds();
  const catalogues = await Promise.all(ids.map((id) => o.modelCatalogues.read(id)));
  const models = new Map(
    catalogues.flatMap((c) => (c === 'unanswered' ? [] : c.models.map((m) => [m.id, m.label]))),
  );
  return {
    hosts: ids.map((id) => {
      const known = o.folders.forHost(id);
      return {
        id,
        name: o.registry.hostLabel(id),
        online: o.hostLink.isOnline(id),
        folders: known ? [...new Set([...known.roots, ...known.recent])] : [],
      };
    }),
    models: [...models].map(([id, name]) => ({ id, name })),
  };
}

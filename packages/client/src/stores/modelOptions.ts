// The model list the account-wide model pickers (Agent → Model for new chats,
// Manager → Model) offer.
//
// The list is the same from any attached host, so it is resolved across the
// attached hosts (`catalogueHostId`) — the user never sees host routing. The
// saved value is always kept as an option, so an unrelated visit to the page
// can never unpin it.

import { anyProviderConnected, usePreference, usePreferencesStore } from './preferencesStore.js';
import { catalogueHostId, usePresenceStore } from './presenceStore.js';
import { useHostModels } from './modelCatalogStore.js';
import { compactModelLabel, errorCopy } from '@patch/wire';

export type ModelListProblem =
  | { kind: 'no-provider' | 'no-host'; text: string }
  /** `detail` is what the host said, for a disclosure; never the sentence itself. */
  | { kind: 'error'; text: string; detail: string };

export function useModelOptions(value: string): {
  options: { id: string; label: string }[];
  /** Why the list may be incomplete, or null when it is the host's real list. */
  problem: ModelListProblem | null;
  /** True while the host's list is still on its way; `options` then holds only a stand-in for `value`. */
  loading: boolean;
} {
  const hosts = usePresenceStore((s) => s.hosts);
  // With no AI connected there is no list to load, and the host's refusal
  // (`upstream`) is not news: the list arrives with the first sign-in.
  const noProvider = usePreferencesStore((s) => anyProviderConnected(s.shared)) === false;
  const catalogueHost = catalogueHostId(hosts);
  const catalogue = useHostModels(catalogueHost);

  const ids = catalogue.models.map((m) => m.id);
  const extra = value && !ids.includes(value) ? [{ id: value, label: value }] : [];
  return {
    loading:
      !noProvider &&
      catalogueHost !== null &&
      (catalogue.status === 'idle' || catalogue.status === 'loading'),
    options: [...extra, ...catalogue.models],
    problem: noProvider
      ? { kind: 'no-provider', text: 'Models appear once you connect a provider.' }
      : catalogueHost === null
        ? { kind: 'no-host', text: 'The model list isn’t available yet.' }
        : catalogue.status === 'error'
          ? { kind: 'error', ...modelErrorCopy(catalogue.error) }
          : null,
  };
}

/** A failed load, said in words; the host's own code goes in `detail`. */
export function modelErrorCopy(
  code: string | null | undefined,
  message?: string,
): { text: string; detail: string } {
  const { title, detail } = errorCopy.fromCode(
    { code: code ?? 'unknown error', message },
    'models',
  );
  return { text: title.text, detail };
}

/**
 * The leading choice of a job's model list: it stores no model, so each fire
 * takes the account's job default, named here by its short name.
 */
export function useJobDefaultLabel(hostId: string | null): string {
  const jobDefault = usePreference((p) => p.jobDefaultModel);
  const catalogued = useHostModels(hostId).models.find((m) => m.id === jobDefault)?.label;
  return `Job default · ${compactModelLabel(jobDefault, catalogued)}`;
}

import { useEffect, useRef } from 'react';
import type { TtsBackendId, TtsVoiceList } from '@patch/wire';
import {
  CATALOG_MAX_AGE_MS,
  voiceCatalogView,
  type CatalogProvider,
  type VoiceCatalogView,
} from '@patch/wire/audio';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useAccountKeys } from './accountKeys.js';

/** The lists Settings shows for a provider, from whichever host read them. */
export function useVoiceCatalog(provider: CatalogProvider): VoiceCatalogView {
  const hosts = usePresenceStore((s) => s.hosts);
  const keys = useAccountKeys() ?? {};
  return voiceCatalogView(
    provider,
    Object.values(hosts).flatMap((h) =>
      h.host
        ? [{ hostName: h.host.hostName, online: h.online, voiceCatalog: h.host.voiceCatalog }]
        : [],
    ),
    keys,
  );
}

/**
 * Asks the hosts to read `provider`'s lists again when Settings opens on a
 * read older than a day, once per opening: the list is what is shown until
 * the new read arrives. `active` is whether the screen is using the provider.
 */
export function useRefreshWhenStale(
  provider: CatalogProvider,
  active: boolean,
  refresh: (provider: CatalogProvider) => void,
): void {
  const view = useVoiceCatalog(provider);
  const asked = useRef(false);
  const readAt = view.state === 'ready' ? view.entry.at : undefined;
  useEffect(() => {
    if (!active || asked.current || readAt === undefined) return;
    if (Date.now() - readAt <= CATALOG_MAX_AGE_MS) return;
    asked.current = true;
    refresh(provider);
  }, [active, readAt, provider, refresh]);
}

/** The voices an engine offers, as the first online host that read them reports (`host.host.ttsVoices`). */
export function useTtsVoices(engine: TtsBackendId): TtsVoiceList | undefined {
  const hosts = usePresenceStore((s) => s.hosts);
  return Object.values(hosts)
    .map((h) => h.host?.ttsVoices?.[engine])
    .find((list) => list !== undefined);
}

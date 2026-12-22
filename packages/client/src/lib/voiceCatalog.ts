import type { TtsBackendId, TtsVoiceList } from '@patch/wire';
import { voiceCatalogView, type CatalogProvider, type VoiceCatalogView } from '@patch/wire/audio';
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

/** The voices an engine offers, as the first online host that read them reports (`host.host.ttsVoices`). */
export function useTtsVoices(engine: TtsBackendId): TtsVoiceList | undefined {
  const hosts = usePresenceStore((s) => s.hosts);
  return Object.values(hosts)
    .map((h) => h.host?.ttsVoices?.[engine])
    .find((list) => list !== undefined);
}

import { firstGap, type VoiceFeature, type VoiceGap } from '@patch/wire/audio';
import { accountKeys } from './accountKeys.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

/**
 * What stops `feature` running now (spec/07 § Readiness). `hostId` names the host it would run on (a
 * call is on its chat's host); without one, every online host that has reported is asked, since an
 * alert can come from any of them. Null: ready, or nothing known yet (preferences not loaded): the
 * host decides, and says so in the same words.
 */
export function voiceGap(feature: VoiceFeature, hostId?: string): VoiceGap | null {
  const { preferences } = usePreferencesStore.getState();
  if (preferences === null) return null;
  const { voiceConfig: config, voiceAgent: agent, callMode } = preferences;
  const hosts = Object.values(usePresenceStore.getState().hosts)
    .filter((h) => (hostId === undefined ? h.online : h.hostId === hostId))
    .flatMap((h) => (h.host ? [h.host] : []));
  return firstGap(feature, { config, agent, callMode, voiceKeys: accountKeys() }, hosts);
}

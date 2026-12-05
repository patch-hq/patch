// Voice features are checked when the user engages with them (spec/07 §
// Readiness): a toggle, a call button, a Settings row. A gap is an invitation
// with a one-step fix, never an error. The requirements are the wire model's,
// the same ones the host refuses by.

import { firstGap, type VoiceFeature, type VoiceGap } from '@patch/wire/audio';
import { accountKeys } from './accountKeys.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { appNavigate } from './appNavigate.js';
import { openFeatureSetup } from './featureSetup.js';

/**
 * What stops `feature` running now. `hostId` names the host it would run on (a
 * call is on its chat's host); without one, every online host that has reported
 * is asked, since an alert can come from any of them. Null: ready.
 */
export function voiceGap(feature: VoiceFeature, hostId?: string): VoiceGap | null {
  const { voiceConfig, voiceAgent, callMode } = usePreferencesStore.getState().preferences;
  // Null until the account's settings have loaded: no key is a gap yet, the host decides.
  const voiceKeys = accountKeys();
  const hosts = Object.values(usePresenceStore.getState().hosts)
    .filter((h) => (hostId === undefined ? h.online : h.hostId === hostId))
    .flatMap((h) => (h.host ? [h.host] : []));
  return firstGap(feature, { config: voiceConfig, agent: voiceAgent, callMode, voiceKeys }, hosts);
}

/**
 * The invitation: what is missing, and the one step that fixes it. A missing
 * key or on-device engine opens the setup window (spec/07 § First use); a gap
 * with nowhere to fix it here says what is missing.
 */
export function inviteSetup(gap: VoiceGap, feature?: VoiceFeature, hostId?: string): void {
  const fix = gap.fix;
  if (
    fix !== null &&
    (fix.page === 'providers' || fix.page === 'hosts' || fix.page === 'dictation')
  ) {
    if (feature?.feature === 'dictation') {
      openFeatureSetup('dictation', { hostId });
      return;
    }
    const kokoro = gap.need.kind === 'engine' && gap.need.engine === 'kokoro';
    openFeatureSetup(kokoro ? 'readAloud' : 'calls', { hostId, gap });
    return;
  }
  useUiStore
    .getState()
    .pushNotice(
      'Voice needs setup',
      fix === null
        ? undefined
        : { label: 'Set up', run: () => appNavigate(`/settings/${fix.page}`) },
      gap.message,
    );
}

/** True when `feature` can run; otherwise shows the invitation and returns false. */
export function ensureVoiceReady(feature: VoiceFeature, hostId?: string): boolean {
  const gap = voiceGap(feature, hostId);
  if (gap === null) return true;
  inviteSetup(gap, feature, hostId);
  return false;
}

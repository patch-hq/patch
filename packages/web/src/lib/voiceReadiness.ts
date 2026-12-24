// Voice features are checked when the user engages with them (spec/07 §
// Readiness): a toggle, a call button, a Settings row. A gap is an invitation
// with a one-step fix, never an error. The requirements are the wire model's,
// the same ones the host refuses by.

import { voiceGap } from '@patch/client';
import type { VoiceFeature, VoiceGap } from '@patch/wire/audio';
import { useUiStore } from '../stores/uiStore.js';
import { openPath } from './open.js';
import { openFeatureSetup } from './featureSetup.js';

/**
 * The invitation: what is missing, and the one step that fixes it. A missing
 * key or on-device engine for a call opens the setup window (spec/07 § First
 * use); anything else says what is missing, with the Settings page that fixes it.
 */
export function inviteSetup(gap: VoiceGap, feature?: VoiceFeature, hostId?: string): void {
  const fix = gap.fix;
  const kokoro = gap.need.kind === 'engine' && gap.need.engine === 'kokoro';
  if (
    !kokoro &&
    fix !== null &&
    (fix.page === 'services' || fix.page === 'hosts' || fix.page === 'dictation')
  ) {
    if (feature?.feature === 'dictation') openFeatureSetup('dictation', { hostId });
    else openFeatureSetup('calls', { hostId, gap });
    return;
  }
  useUiStore
    .getState()
    .pushNotice(
      'Voice needs setup',
      fix === null ? undefined : { label: 'Set up', run: () => openPath(`/settings/${fix.page}`) },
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

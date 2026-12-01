// The account-wide reach (spec/09 § Reaching the user): Notify or Auto-notify. The Manager's ⋯ menu flips it.

import { Alert } from 'react-native';
import { useSettingsStore } from '../stores/settingsStore';
import { ensureVoiceReady } from './voiceReadiness';

/** Flip reach. Does nothing before the server has said which reach the account has. */
export async function toggleReach(): Promise<void> {
  const reach = useSettingsStore.getState().data?.preferences.reach;
  if (reach === undefined) return;
  const auto = reach === 'auto-notify';
  // Spoken alerts are checked the moment they are asked for, not when the first one plays.
  if (!auto && !ensureVoiceReady({ feature: 'spoken-alert' })) return;
  try {
    await useSettingsStore.getState().updatePreferences({ reach: auto ? 'notify' : 'auto-notify' });
  } catch (e) {
    Alert.alert('Settings failed', (e as Error).message);
  }
}

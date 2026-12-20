// The account-wide reach (spec/09 § Reaching the user): Notify or Auto-notify. The Manager's ⋯ menu flips it.

import { usePreferencesStore } from '@patch/client';
import { Alert } from 'react-native';
import { ensureVoiceReady } from './voiceReadiness';

/** Flip reach. Does nothing before the server has said which reach the account has. */
export async function toggleReach(): Promise<void> {
  const { loaded, preferences } = usePreferencesStore.getState();
  if (!loaded) return;
  const reach = preferences.reach;
  const auto = reach === 'auto-notify';
  // Spoken alerts are checked the moment they are asked for, not when the first one plays.
  if (!auto && !ensureVoiceReady({ feature: 'spoken-alert' })) return;
  try {
    await usePreferencesStore.getState().update({ reach: auto ? 'notify' : 'auto-notify' });
  } catch (e) {
    Alert.alert('Settings failed', (e as Error).message);
  }
}

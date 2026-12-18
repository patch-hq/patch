// Patch Voice reaches the server at the account's Voice-only app address
// (spec/07 § Voice-only app → Setting it up): the address a blocker does not list.
// A code it scans may carry another address (the main app's), which is enough to pair
// with; once the account's settings have loaded, the route moves to the account's
// address, whenever it is set, and everything that follows uses it.

import { getWs, resetWs } from '../api/ws';
import { getRoute, setRoute } from '../config';
import { pointUpdatesAtServer } from '../lib/updateSource';
import { useSettingsStore } from '../stores/settingsStore';

/**
 * Aim the route at the account's Voice-only app address when it is set and the
 * route is not already there: the socket reconnects there and updates come from it.
 * Returns whether the route moved. Throws when the address is not one a route can take.
 */
export function reaimAtVoiceAddress(): boolean {
  const address = (useSettingsStore.getState().data?.preferences.voiceAppAddress ?? '').trim();
  if (address === '') return false;
  const route = getRoute();
  if (route?.kind === 'direct' && route.url === address.replace(/\/$/, '')) return false;
  setRoute({ kind: 'direct', url: address });
  pointUpdatesAtServer();
  resetWs();
  getWs().connect();
  return true;
}

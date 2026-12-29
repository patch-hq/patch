// Patch Voice reaches the server at the account's Voice-only app address
// (spec/07 § Voice-only app → Setting it up): the address a blocker does not list.
// A code it scans may carry another address (the main app's), which is enough to pair
// with; once the account's settings have loaded, the route moves to the account's
// address, whenever it is set, and everything that follows uses it. The credential goes
// where that setting points, and more than the person may write it, so they are shown the
// address and say yes first.

import { requirePreferences } from '@patch/client';
import { getWs, resetWs } from '../api/ws';
import { getRoute, setRoute } from '../config';
import { confirm } from '../lib/dialogs';
import { pointUpdatesAtServer } from '../lib/updateSource';

/**
 * Aim the route at the account's Voice-only app address when it is set, the route is
 * not already there and the person agrees: the socket reconnects there and updates
 * come from it. Resolves to whether the route moved. Throws when the address is not one a route can take.
 */
export async function reaimAtVoiceAddress(): Promise<boolean> {
  const address = (requirePreferences().voiceAppAddress ?? '').trim();
  if (address === '') return false;
  const route = getRoute();
  if (route?.kind === 'direct' && route.url === address.replace(/\/$/, '')) return false;
  if (!(await confirm('Move Patch Voice to this address?', 'Move', address))) return false;
  setRoute({ kind: 'direct', url: address });
  pointUpdatesAtServer();
  resetWs();
  getWs().connect();
  return true;
}

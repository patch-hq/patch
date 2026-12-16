import type { FastifyInstance } from 'fastify';
import { EXPERIMENTAL_FEATURES } from '@patch/wire';
import { experimentalList, experimentalSet } from '@patch/wire/control';
import type { ServerApiRpc } from '../accountsClient.js';
import { linkFailure, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface ExperimentalDeps {
  /** One REST call to the server over the link; the switches live in the account's shared settings. */
  serverApi: ServerApiRpc;
}

const SETTINGS_PATH = '/api/settings/shared';

/** `patch_experimental_*`: the account-wide Settings → Experimental features switches, read and changed for the user. */
export function registerExperimental(
  app: FastifyInstance,
  kit: RouteKit,
  deps: ExperimentalDeps,
): void {
  const call = async (method: 'GET' | 'PATCH', body?: unknown) => {
    let ans;
    try {
      ans = await deps.serverApi({ method, path: SETTINGS_PATH, ...(body ? { body } : {}) });
    } catch (err) {
      throw linkFailure(err, 502);
    }
    if (ans.status >= 400) {
      throw refuse(ans.status, 'settings_refused', `server answered ${ans.status}`);
    }
    const settings = (ans.body as { settings: Record<string, unknown> }).settings;
    return {
      features: EXPERIMENTAL_FEATURES.map((f) => ({
        ...f,
        enabled: settings[f.key] === true,
      })),
    };
  };

  kit.route(app, experimentalList, () => call('GET'));
  kit.route(app, experimentalSet, ({ body: { feature, enabled } }) =>
    call('PATCH', { [feature]: enabled }),
  );
}

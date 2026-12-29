import type { FastifyInstance } from 'fastify';
import { EXPERIMENTAL_FEATURES } from '@patch/wire';
import { experimentalList } from '@patch/wire/control';
import type { ServerApiRpc } from '../accountsClient.js';
import { askServer } from './errors.js';
import { open, type RouteKit } from './kit.js';

export interface ExperimentalDeps {
  /** One REST call to the server over the link; the switches live in the account's shared settings. */
  serverApi: ServerApiRpc;
}

const SETTINGS_PATH = '/api/settings/shared';

/** `patch_experimental_list`: the account-wide Settings → Experimental features switches, read for the user. */
export function registerExperimental(
  app: FastifyInstance,
  kit: RouteKit,
  deps: ExperimentalDeps,
): void {
  kit.route(
    app,
    experimentalList,
    open(async () => {
      const ans = await askServer(deps.serverApi, { method: 'GET', path: SETTINGS_PATH });
      const settings = (ans as { settings: Record<string, unknown> }).settings;
      return {
        features: EXPERIMENTAL_FEATURES.map((f) => ({
          ...f,
          enabled: settings[f.key] === true,
        })),
      };
    }),
  );
}

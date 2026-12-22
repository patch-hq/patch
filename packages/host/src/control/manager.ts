import type { FastifyInstance } from 'fastify';
import { SPECIAL_THREAD_IDS, type ManagerFinishedStatus } from '@patch/wire';
import { hostsList, managerSet, managerStatus } from '@patch/wire/control';
import type { ServerApiAnswer, ServerApiCall, ServerApiRpc } from '../accountsClient.js';
import { hostOnly } from './caller.js';
import { linkFailure, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface ManagerDeps {
  /** One REST call to the server over the link; hosts, settings and the Manager's state all live there. */
  serverApi: ServerApiRpc;
}

const APPLY_WAIT_MS = 5000;
const APPLY_POLL_MS = 250;
const MANAGER_PATH = `/api/chats/${SPECIAL_THREAD_IDS.manager}`;

/** `patch_hosts` and `patch_manager`: what the Manager reads and switches instead of shelling out to the CLI. */
export function registerManager(app: FastifyInstance, kit: RouteKit, deps: ManagerDeps): void {
  const call = async (what: string, c: ServerApiCall): Promise<unknown> => {
    let ans: ServerApiAnswer;
    try {
      ans = await deps.serverApi(c);
    } catch (err) {
      throw linkFailure(err, 502);
    }
    if (ans.status >= 400) {
      throw refuse(ans.status, 'server_refused', `${what}: server answered ${ans.status}`);
    }
    return ans.body;
  };

  const state = async () => {
    const [chat, shared, finished] = await Promise.all([
      call('manager chat', { method: 'GET', path: MANAGER_PATH }),
      call('settings', { method: 'GET', path: '/api/settings/shared' }),
      call('finished chats', { method: 'GET', path: '/api/manager/finished' }),
    ]);
    const settings = (
      shared as { settings: { managerWake: never; managerWakeIntervalMinutes: number } }
    ).settings;
    const f = finished as ManagerFinishedStatus;
    return {
      autoManager: (chat as { disabled?: boolean }).disabled !== true,
      finished: {
        mode: settings.managerWake,
        intervalMinutes: settings.managerWakeIntervalMinutes,
        waiting: f.waiting,
        sending: f.sending,
        lastSent: f.lastSent,
        ...(f.held !== undefined ? { held: f.held } : {}),
      },
    };
  };

  kit.route(app, hostsList, async () => {
    const body = (await call('hosts', { method: 'GET', path: '/api/hosts' })) as {
      hosts: {
        hostId: string;
        hostName: string | null;
        online: boolean;
        hostVersion?: string;
        updateAvailable?: boolean;
        compat?: string;
      }[];
    };
    return {
      hosts: body.hosts.map(({ hostVersion, ...h }) => ({
        ...h,
        ...(hostVersion !== undefined ? { version: hostVersion } : {}),
      })),
    };
  });

  kit.route(app, managerStatus, () => state());

  kit.route(
    app,
    managerSet,
    async ({ body: { autoManager } }) => {
      await call('switching the Manager', {
        method: 'POST',
        path: `${MANAGER_PATH}/disable`,
        body: { disabled: !autoManager },
      });
      // The server relays the switch to the Manager's home host, which confirms it on the chat row: wait for that,
      // so the answer is what is true now, and say so when the host never confirms.
      const deadline = Date.now() + APPLY_WAIT_MS;
      for (;;) {
        const now = await state();
        if (now.autoManager === autoManager) return now;
        if (Date.now() >= deadline) {
          throw refuse(
            504,
            'not_applied',
            `the Manager is still ${autoManager ? 'off' : 'on'}: its home host did not confirm the change`,
          );
        }
        await new Promise((r) => setTimeout(r, APPLY_POLL_MS));
      }
    },
    hostOnly,
  );
}

import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { ToolCtx } from './ctx.js';

export function registerManager(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_hosts',
    {
      _meta: {
        blurb:
          'Lists every computer on the account: whether it is online and what version it runs.',
      },
      description:
        "List every computer registered to the account as { hostId, hostName, online, version?, updateAvailable?, compat? }. `online` is whether it is reachable now; `version` is the Patch build it runs (absent until it has reported since the server started); `updateAvailable` means a newer build is published for it; `compat` is the server's verdict on that version (compatible, too_old or too_new). Use it to see which computers are up and healthy instead of running the patch CLI. To see why one is offline, read its log with patch_host_log.",
      inputSchema: {},
    },
    async () => run(contract.hostsList, {}),
  );

  server.registerTool(
    'patch_manager',
    {
      _meta: {
        blurb: 'Reads the Manager’s settings and status, and turns Auto manager on or off.',
      },
      description:
        'Read the Manager’s state: { autoManager, finished: { mode, intervalMinutes, waiting, sending, lastSent, held? } }. `autoManager` is whether the Manager chat is switched on. `finished.mode` is when finished chats are sent to the Manager (off, each, batched) and `intervalMinutes` the batch interval; `waiting` and `sending` count chats queued and in an unconfirmed delivery, `lastSent` is the last confirmed delivery { at (ms-epoch), chats }, and `held` says why queued chats are not going. Pass `autoManager` to turn the Manager on or off for the user, as Settings → Manager does; only do so when asked, and say you did. The call answers with the state after the change and fails if the Manager’s home host does not confirm it.',
      inputSchema: {
        autoManager: z
          .boolean()
          .optional()
          .describe('true turns the Manager on, false turns it off. Omit to only read.'),
      },
    },
    async ({ autoManager }) =>
      autoManager === undefined
        ? run(contract.managerStatus, {})
        : run(contract.managerSet, { body: { autoManager } }),
  );
}

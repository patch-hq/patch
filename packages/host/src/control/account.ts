import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BACKEND_IDS, ScreensRequestEvent } from '@patch/wire';
import type { ScreenRequest } from '@patch/wire';
import type { AccountsRpc, ServerApiRpc } from '../accountsClient.js';
import type { ServerEventsClient } from '../serverEventsClient.js';
import { linkFailure, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface AccountDeps {
  /** The shared accounts over the server link: list, and change order or strategy. */
  accountsRpc: AccountsRpc;
  /** One REST call to the server over the link, for the host's own CLI (`/server-api`). */
  serverApi: ServerApiRpc;
  /** The account's event stream over the link, for `/server-events` (newline-delimited JSON). */
  serverEvents: Pick<ServerEventsClient, 'subscribe'>;
  /**
   * The user's edits of Patch tools' descriptions (spec/06 § Tool prompts),
   * read on each request so the tools process a turn starts sees the current set.
   */
  toolPromptOverrides: () => Record<string, string>;
  /** What the server holds for each screen. Resolves with the sentence to return; rejects with a refusal. */
  screens: (req: ScreenRequest) => Promise<string>;
}

const ServerApiBody = z
  .object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1),
    body: z.unknown().optional(),
  })
  .strict();
const AccountsBackendParams = z.object({ backendId: z.enum(BACKEND_IDS) }).strict();
const AccountsOrderBody = z.object({ accountIds: z.array(z.string().min(1)).min(1) }).strict();
const AccountsStrategyBody = z
  .object({ strategy: z.enum(['priority', 'round-robin', 'soonest-reset', 'least-used']) })
  .strict();

const ScreenRequestBody = ScreensRequestEvent.omit({ type: true, requestId: true });

export function registerAccount(app: FastifyInstance, _kit: RouteKit, deps: AccountDeps): void {
  // ---- shared accounts (over the server link) ----------------------------
  // `/accounts*` is the host's own CLI (local key); `/internal/accounts` is
  // the MCP child (`patch_list_accounts`). All go to the server, which owns the
  // order and strategy, so none needs a separate login.
  const accountsCall = async (req: Parameters<AccountsRpc>[0]): Promise<unknown> => {
    try {
      return await deps.accountsRpc(req);
    } catch (err) {
      throw linkFailure(err, 400);
    }
  };
  // The CLI's way to the server from this host: relayed over the link, so
  // it needs no credential of its own. The server decides what is relayable.
  app.post('/server-api', async (req, reply) => {
    const body = parse(ServerApiBody, req.body);
    try {
      const ans = await deps.serverApi(body);
      return reply.code(ans.status).send(ans.body ?? '');
    } catch (err) {
      throw linkFailure(err, 500);
    }
  });
  // `patch logs` on this host: the account's events, relayed over the link.
  app.get('/server-events', async (req, reply) => {
    const raw = reply.raw;
    let stop: (() => void) | null = null;
    let ended = false;
    const finish = (): void => {
      if (ended) return;
      ended = true;
      stop?.();
      raw.end();
    };
    try {
      stop = deps.serverEvents.subscribe({
        onEvent: (event) => {
          if (!ended) raw.write(JSON.stringify(event) + '\n');
        },
        onEnd: (reason) => {
          if (!ended) raw.write(JSON.stringify({ type: 'stream.error', message: reason }) + '\n');
          stop = null;
          finish();
        },
      });
    } catch (err) {
      throw linkFailure(err, 500, 500);
    }
    reply.hijack();
    raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    // Headers out now so the CLI knows the subscription is live.
    raw.write('');
    req.raw.on('close', finish);
  });
  app.get('/accounts', async () => accountsCall({ op: 'list' }));
  app.get('/internal/tool-prompts', async () => deps.toolPromptOverrides());
  app.get('/internal/accounts', async () => accountsCall({ op: 'list' }));
  app.put('/accounts/:backendId/order', async (req) => {
    const { backendId } = parse(AccountsBackendParams, req.params);
    const { accountIds } = parse(AccountsOrderBody, req.body);
    return accountsCall({ op: 'order', backendId, accountIds });
  });
  app.put('/accounts/:backendId/strategy', async (req) => {
    const { backendId } = parse(AccountsBackendParams, req.params);
    const { strategy } = parse(AccountsStrategyBody, req.body);
    return accountsCall({ op: 'strategy', backendId, strategy });
  });

  // patch_list_screens / patch_show_on_screen / patch_update_screen / patch_remove_from_screen.
  app.post('/internal/screens', async (req) => {
    const body = parse(ScreenRequestBody, req.body);
    try {
      return { message: await deps.screens(body) };
    } catch (err) {
      throw refuse(409, 'screen_refused', err);
    }
  });
}

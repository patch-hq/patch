import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ScreenRequest } from '@patch/wire';
import type { AccountsRpc, ServerApiRpc } from '../accountsClient.js';
import type { ServerEventsClient } from '../serverEventsClient.js';
import {
  accounts,
  accountsList,
  accountsOrder,
  accountsStrategy,
  screens,
  toolPrompts,
} from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { acrossAccount, hostOnly, isPersonsChatAction, serverPath } from './caller.js';
import { linkFailure, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface AccountDeps {
  daemon: Daemon;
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
export function registerAccount(app: FastifyInstance, kit: RouteKit, deps: AccountDeps): void {
  // `/accounts*` is the host's own CLI, `/internal/accounts` the MCP child. Both go to the server,
  // which owns the order and strategy.
  const accountsCall = async (req: Parameters<AccountsRpc>[0]): Promise<unknown> => {
    try {
      return await deps.accountsRpc(req);
    } catch (err) {
      throw linkFailure(err, 400);
    }
  };
  // Relayed over the link, so the CLI needs no credential of its own; the server decides what is relayable.
  app.post('/server-api', async (req, reply) => {
    acrossAccount(req, deps.daemon);
    const body = parse(ServerApiBody, req.body);
    const path = serverPath(body.path);
    // The same rule as the chat routes' own (`onOwner`), which this would otherwise go around.
    if (isPersonsChatAction(path)) hostOnly(req);
    try {
      const ans = await deps.serverApi({ ...body, path: path.pathname + path.search });
      return reply.code(ans.status).send(ans.body ?? '');
    } catch (err) {
      throw linkFailure(err, 500);
    }
  });
  app.get('/server-events', async (req, reply) => {
    hostOnly(req);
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
  kit.route(app, accountsList, () => accountsCall({ op: 'list' }));
  kit.route(app, toolPrompts, () => deps.toolPromptOverrides());
  kit.route(app, accounts, () => accountsCall({ op: 'list' }));
  kit.route(
    app,
    accountsOrder,
    ({ params: { backendId }, body: { accountIds } }) =>
      accountsCall({ op: 'order', backendId, accountIds }),
    hostOnly,
  );
  kit.route(
    app,
    accountsStrategy,
    ({ params: { backendId }, body: { strategy } }) =>
      accountsCall({ op: 'strategy', backendId, strategy }),
    hostOnly,
  );

  kit.route(app, screens, async ({ body }) => {
    try {
      return { message: await deps.screens(body) };
    } catch (err) {
      throw refuse(409, 'screen_refused', err);
    }
  });
}

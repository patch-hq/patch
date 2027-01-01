import type { FastifyInstance } from 'fastify';
import type { ScreenRequest } from '@patch/wire';
import type { AccountsRpc, ServerApiRpc } from '../accountsClient.js';
import { accessIn, throwIfNotAllowed, type Asking } from '../permission/asking.js';
import { bedtimeUse } from '../permission/uses.js';
import type { ServerEventsClient } from '../serverEventsClient.js';
import {
  accounts,
  accountsList,
  accountsOrder,
  accountsStrategy,
  screens,
  toolPrompts,
} from '@patch/wire/control';
import { askingChat, serverPath } from './caller.js';
import { linkFailure, refuse } from './errors.js';
import { serverApiRelay, serverEventsRelay } from './hostRoutes.js';
import { asks, open, serverDecides, switchedOn, type RouteKit } from './kit.js';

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

export function registerAccount(app: FastifyInstance, kit: RouteKit, deps: AccountDeps): void {
  // `/accounts*` is the host's own CLI, `/internal/accounts` the MCP child. Both go to the server,
  // which owns the order and strategy.
  const accountsCall = async (
    req: Parameters<AccountsRpc>[0],
    asking: Asking = {},
  ): Promise<unknown> => {
    try {
      return await deps.accountsRpc(req, asking);
    } catch (err) {
      throw linkFailure(err, 400);
    }
  };
  // Relayed over the link, so the CLI needs no credential of its own; the server decides what is relayable.
  kit.route(
    app,
    serverApiRelay,
    serverDecides(async ({ body, req, reply, attempt }) => {
      const path = serverPath(body.path);
      const call = { ...body, path: path.pathname + path.search, ...askingChat(req) };
      try {
        const ans = await attempt(async (asking) => {
          const answer = await deps.serverApi({ ...call, ...asking });
          throwIfNotAllowed(accessIn(answer));
          return answer;
        });
        return reply.code(ans.status).send(ans.body ?? '');
      } catch (err) {
        throw linkFailure(err, 500);
      }
    }),
  );
  kit.route(
    app,
    serverEventsRelay,
    asks(({ req, reply }) => ({
      uses: [{ request: 'chats.see', subject: { what: 'activity' } }],
      value: 'events',
      run: () => {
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
              if (!ended) {
                raw.write(JSON.stringify({ type: 'stream.error', message: reason }) + '\n');
              }
              stop = null;
              finish();
            },
          });
        } catch (err) {
          throw linkFailure(err, 500, 500);
        }
        reply.hijack();
        raw.writeHead(200, {
          'content-type': 'application/x-ndjson',
          'cache-control': 'no-store',
        });
        // Headers out now so the CLI knows the subscription is live.
        raw.write('');
        req.raw.on('close', finish);
        return undefined;
      },
    })),
  );
  kit.route(
    app,
    accountsList,
    switchedOn(() => ({ run: () => accountsCall({ op: 'list' }) })),
  );
  kit.route(
    app,
    toolPrompts,
    open(() => deps.toolPromptOverrides()),
  );
  kit.route(
    app,
    accounts,
    switchedOn(() => ({ run: () => accountsCall({ op: 'list' }) })),
  );
  kit.route(
    app,
    accountsOrder,
    serverDecides(({ params: { backendId }, body: { accountIds }, req, attempt }) =>
      attempt((asking) =>
        accountsCall({ op: 'order', backendId, accountIds, ...askingChat(req) }, asking),
      ),
    ),
  );
  kit.route(
    app,
    accountsStrategy,
    serverDecides(({ params: { backendId }, body: { strategy }, req, attempt }) =>
      attempt((asking) =>
        accountsCall({ op: 'strategy', backendId, strategy, ...askingChat(req) }, asking),
      ),
    ),
  );

  kit.route(
    app,
    screens,
    switchedOn(({ body }) => ({
      ...bedtimeUse(body),
      run: async () => {
        try {
          return { message: await deps.screens(body) };
        } catch (err) {
          throw refuse(409, 'screen_refused', err);
        }
      },
    })),
  );
}

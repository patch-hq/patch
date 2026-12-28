// Server-side host-link bridge for `patch.accounts.request` events.
//
// A host's own CLI and agents read the shared accounts, in order, through the
// link the host already holds. Changing the order or a strategy is an account
// action: a chat's agent may do it once it is allowed, and a request naming no
// chat is refused, since an older host does not say whose it is.

import type { Logger } from 'pino';
import {
  needsPerson,
  PatchAccountsRequestEvent,
  type ApprovalRequired,
  type SensitiveRefusal,
  type WireEvent,
} from '@patch/wire';
import type { HostLink } from './host-link.js';
import { wordsFor } from './permissions/answer.js';
import type { Permissions } from './permissions/permit.js';
import { named, use } from './permissions/stance.js';
import { SettingsError, type SharedSettingsService } from './shared-settings/index.js';

const BRIDGE_SURFACE_ID = 'accounts-rpc-bridge';

type ReplyError = { code: string; message: string };

export interface AttachAccountsBridgeOptions {
  link: HostLink;
  shared: SharedSettingsService;
  permissions: Pick<Permissions, 'permit'>;
  logger: Logger;
}

/** What an order or strategy request would do, or nothing when it does not say enough to do it. */
function changeOf(
  req: PatchAccountsRequestEvent,
  shared: SharedSettingsService,
): { says: string; run: () => void } | undefined {
  const { op, backendId, accountIds, strategy } = req;
  if (backendId === undefined) return undefined;
  if (op === 'order' && accountIds !== undefined) {
    const { claude, codex } = shared.changedEvent().secrets;
    const label = (id: string) => [...claude, ...codex].find((a) => a.id === id)?.label;
    return {
      says: `Reorder the accounts: ${accountIds.map((id) => named(label(id), id)).join(', ')}`,
      run: () => shared.order(backendId, accountIds),
    };
  }
  if (op === 'strategy' && strategy !== undefined) {
    return {
      says: `Choose between accounts by: ${strategy}`,
      run: () => shared.setStrategy(backendId, strategy),
    };
  }
  return undefined;
}

/** The shared accounts in order, with each backend's routing strategy. */
export function accountsView(shared: SharedSettingsService): {
  strategy: { claude: string; codex: string };
  claude: unknown[];
  codex: unknown[];
} {
  const { settings, secrets } = shared.changedEvent();
  return {
    strategy: settings.accountStrategy,
    claude: secrets.claude,
    codex: secrets.codex,
  };
}

export function attachAccountsRpcBridge(opts: AttachAccountsBridgeOptions): () => void {
  const { link, shared, permissions, logger } = opts;
  return link.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type !== 'patch.accounts.request') return;
    if (fromHostId === null) {
      logger.error(
        { requestId: event.requestId },
        'accounts-rpc-bridge: request with no originating host; dropping (cannot route a reply)',
      );
      return;
    }
    const send = (
      answer:
        | { ok: true; result: unknown }
        | { ok: false; error: ReplyError; sensitive?: ApprovalRequired | SensitiveRefusal },
    ) =>
      void link.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.accounts.response',
        requestId: event.requestId,
        ...answer,
      });
    const parsed = PatchAccountsRequestEvent.safeParse(event);
    if (!parsed.success) {
      return send({ ok: false, error: { code: 'invalid_input', message: parsed.error.message } });
    }
    const req = parsed.data;
    const { op, chatId, backendId, approvalId, restricted } = req;
    if (op === 'list') return send({ ok: true, result: accountsView(shared) });
    if (chatId === undefined) {
      const { error: code, message } = needsPerson(`change the account ${op}`);
      return send({ ok: false, error: { code, message } });
    }
    const change = changeOf(req, shared);
    if (!change) {
      const message = `${op} needs backendId and ${op === 'order' ? 'accountIds' : 'strategy'}`;
      return send({ ok: false, error: { code: 'invalid_input', message } });
    }
    const { says, run } = change;
    void permissions
      .permit({
        asker: { hostId: fromHostId, chatId, approvalId, restricted },
        uses: [use('account.accounts', { backend: backendId, change: says })],
        runs: { op, accountIds: req.accountIds, strategy: req.strategy },
      })
      .then((permission) => {
        if (!permission.ok) {
          const { refusal: sensitive } = permission;
          const error = { code: 'forbidden', message: wordsFor(sensitive) };
          return send({ ok: false, error, sensitive });
        }
        run();
        send({ ok: true, result: accountsView(shared) });
      })
      .catch((err: Error) => {
        if (err instanceof SettingsError) {
          return send({ ok: false, error: { code: err.code, message: err.message } });
        }
        logger.error({ err, op, requestId: req.requestId }, 'accounts-rpc-bridge: failed');
        send({ ok: false, error: { code: 'internal', message: err.message } });
      });
  });
}

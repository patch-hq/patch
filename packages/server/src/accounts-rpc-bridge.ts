// Server-side host-link bridge for `patch.accounts.request` events.
//
// A host's own CLI and agents read the shared accounts, in order, through the
// link the host already holds. Changing the order or a strategy is an account
// action, so a host is refused it (spec/10 § What's trusted vs untrusted); the
// answer goes back to the host that asked.

import type { Logger } from 'pino';
import { needsPerson, PatchAccountsRequestEvent, type WireEvent } from '@patch/wire';
import type { HostLink } from './host-link.js';
import type { SharedSettingsService } from './shared-settings/index.js';

const BRIDGE_SURFACE_ID = 'accounts-rpc-bridge';

type ReplyError = { code: string; message: string };

export interface AttachAccountsBridgeOptions {
  link: HostLink;
  shared: SharedSettingsService;
  logger: Logger;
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
  const { link, shared, logger } = opts;
  return link.onEvent((event: WireEvent, fromHostId: string | null) => {
    if (event.type !== 'patch.accounts.request') return;
    if (fromHostId === null) {
      logger.error(
        { requestId: event.requestId },
        'accounts-rpc-bridge: request with no originating host; dropping (cannot route a reply)',
      );
      return;
    }
    const send = (answer: { ok: true; result: unknown } | { ok: false; error: ReplyError }) =>
      void link.sendTo(fromHostId, BRIDGE_SURFACE_ID, {
        type: 'patch.accounts.response',
        requestId: event.requestId,
        ...answer,
      });
    const parsed = PatchAccountsRequestEvent.safeParse(event);
    if (!parsed.success) {
      return send({ ok: false, error: { code: 'invalid_input', message: parsed.error.message } });
    }
    const { op } = parsed.data;
    if (op !== 'list') {
      const { error: code, message } = needsPerson(`change the account ${op}`);
      return send({ ok: false, error: { code, message } });
    }
    send({ ok: true, result: accountsView(shared) });
  });
}

// The host half of the shared-accounts RPC: ask the server for the shared
// accounts (their order and strategy), or change them, over the link the host
// already holds. Same shape as `PadClient`. NO FALLBACK: an offline link, a
// timeout or a server refusal all raise with the server's own reason.

import type { LinkPort } from './linkPort.js';
import { PendingRequests } from './pendingRequests.js';
import type { WireEvent } from '@patch/wire';
import { PatchAccountsResponseEvent, type ProviderBackendId } from '@patch/wire';
import { throwIfSensitive, type Asking } from './permission/asking.js';

export type AccountsRequest =
  | { op: 'list' }
  | { op: 'order'; backendId: ProviderBackendId; accountIds: string[] }
  | {
      op: 'strategy';
      backendId: ProviderBackendId;
      strategy: 'priority' | 'round-robin' | 'soonest-reset' | 'least-used';
    };

/** `chatId`: the chat whose agent asks; absent for a person at this host's own terminal. */
export type AccountsRpc = (
  req: AccountsRequest & { chatId?: string },
  asking: Asking,
) => Promise<unknown>;

/** The server refused: carries its code (`invalid_order`, `unknown_backend`, ...). */
export class AccountsRpcError extends Error {
  override readonly name = 'AccountsRpcError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AccountsClientOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  requestTimeoutMs?: number;
  idGen?: () => string;
}

export class AccountsClient {
  private readonly pending: PendingRequests;

  constructor(opts: AccountsClientOptions) {
    this.pending = new PendingRequests({
      emit: opts.emit,
      isLinkOnline: opts.isLinkOnline,
      timeoutMs: opts.requestTimeoutMs ?? 15_000,
      idGen: opts.idGen,
    });
  }

  /** Feed a `patch.accounts.response` in. True when it matched a waiting request. */
  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.accounts.response') return false;
    const parsed = PatchAccountsResponseEvent.safeParse(event);
    if (!parsed.success) return false;
    return this.pending.settle(parsed.data.requestId, () => {
      if (parsed.data.ok) return parsed.data.result;
      throwIfSensitive(parsed.data.sensitive);
      throw new AccountsRpcError(
        parsed.data.error?.code ?? 'internal',
        parsed.data.error?.message ?? 'the accounts request failed on the server',
      );
    });
  }

  request: AccountsRpc = (input, asking) =>
    this.pending.send(
      (requestId) =>
        ({ type: 'patch.accounts.request', requestId, ...input, ...asking }) as WireEvent,
      {
        offline: () =>
          new AccountsRpcError('link_offline', 'accounts: host→server link is offline'),
        timeout: (ms) =>
          new AccountsRpcError('timeout', `accounts: the server did not answer within ${ms}ms`),
      },
    );
}

/**
 * Resolve what a caller typed — an account id, or its label (case-insensitive)
 * — to exactly one stored account. Ambiguous or unknown refs raise, naming the
 * candidates: running a chat on the wrong account is the failure this prevents.
 */
export function resolveAccountRef(
  ref: string,
  held: ReadonlyArray<{ id: string; label: string }>,
): string {
  const byId = held.find((a) => a.id === ref);
  if (byId) return byId.id;
  const wanted = ref.trim().toLowerCase();
  const byLabel = held.filter((a) => a.label.trim().toLowerCase() === wanted);
  if (byLabel.length === 1) return byLabel[0]!.id;
  const names = held.map((a) => `${a.label} (${a.id})`).join(', ') || 'none';
  throw new AccountRefError(
    byLabel.length > 1
      ? `account "${ref}" matches more than one account (${byLabel.map((a) => a.id).join(', ')}); use the id`
      : `no account "${ref}" on this host (holds: ${names})`,
  );
}

export class AccountRefError extends Error {
  override readonly name = 'AccountRefError';
}

export interface ServerApiCall extends Asking {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** The chat whose agent asks, which the server holds to the same rules whichever host has the target. */
  chatId?: string;
}
export interface ServerApiAnswer {
  status: number;
  body?: unknown;
}
export type ServerApiRpc = (call: ServerApiCall) => Promise<ServerApiAnswer>;

/** The host half of `patch.api.request`: one REST call to the server, over the link. */
export class ServerApiClient {
  private readonly pending: PendingRequests;

  constructor(
    o: Pick<LinkPort, 'emit' | 'isLinkOnline'> & {
      requestTimeoutMs?: number;
      idGen?: () => string;
    },
  ) {
    this.pending = new PendingRequests({
      emit: o.emit,
      isLinkOnline: o.isLinkOnline,
      timeoutMs: o.requestTimeoutMs ?? 30_000,
      idGen: o.idGen,
    });
  }

  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.api.response') return false;
    return this.pending.settle(event.requestId, () => ({
      status: event.status,
      ...(event.body !== undefined ? { body: event.body } : {}),
    }));
  }

  request: ServerApiRpc = (call) =>
    this.pending.send(
      (requestId) => ({ type: 'patch.api.request', requestId, ...call }) as WireEvent,
      {
        offline: () =>
          new AccountsRpcError('link_offline', 'server api: host→server link is offline'),
        timeout: (ms) => new AccountsRpcError('timeout', `server api: no answer within ${ms}ms`),
      },
    );
}

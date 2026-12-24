// The Agent Client Protocol adapter (spec/02 § Provider adapters).
//
// The backend answers what is the host's to know of an agent before a chat's process starts: which agent a
// model names, that its command is here, that the chat's saved session is its own. The process itself, from
// `initialize` to the last prompt, is `AcpSession` (providers/acp/AcpSession.ts).
//
// A chat's session id is `acp-<agent>-r-<the agent's session id>` (or `-h-` and the id in hex, for an agent
// whose ids have characters Patch's session ids cannot carry).

import { parseAcpModel, type AcpAgentConfig } from '@patch/wire';
import { AcpClosedError } from './acpConnection.js';
import { loadsProject } from './folderTrust.js';
import { isAuthError, type AcpRegistry } from './acpRegistry.js';
import { AcpSession } from './providers/acp/AcpSession.js';
import { TurnFailedError } from './providers/claude/limits.js';
import type { ProviderSession } from './providers/session.js';
import { type SdkBackend, type SdkRunOptions } from './sdkBackend.js';

export const ACP_SESSION_PREFIX = 'acp-';

export function encodeAcpSessionId(agentId: string, nativeId: string): string {
  return /^[A-Za-z0-9-]+$/.test(nativeId)
    ? `${ACP_SESSION_PREFIX}${agentId}-r-${nativeId}`
    : `${ACP_SESSION_PREFIX}${agentId}-h-${Buffer.from(nativeId, 'utf8').toString('hex')}`;
}

export function decodeAcpSessionId(
  id: string | undefined,
): { agentId: string; nativeId: string } | undefined {
  const m = /^acp-([a-z0-9]+)-(r|h)-(.+)$/.exec(id ?? '');
  if (!m) return undefined;
  return {
    agentId: m[1]!,
    nativeId: m[2] === 'r' ? m[3]! : Buffer.from(m[3]!, 'hex').toString('utf8'),
  };
}

/** A turn the agent refused for want of a sign-in or key. */
export class AcpSignedOutError extends TurnFailedError {
  override readonly name = 'AcpSignedOutError';
  constructor(
    label: string,
    /** The provider refused the key itself, in the agent's words; absent for a missing sign-in. */
    readonly rejectedKey?: string,
  ) {
    super(
      rejectedKey !== undefined
        ? `${label} refused its API key: ${rejectedKey}. Replace the key under Settings → Providers.`
        : `${label} is not signed in on this host. Add an API key for it under Settings → Providers, or sign in to it on this host from there.`,
      undefined,
      false,
      // Only a person adding a key changes this: it is never tried again.
      true,
    );
  }
}

/** A provider refusing the key itself: invalid, revoked or not allowed. */
const REJECTED_KEY =
  /api[ _-]?key (is )?not valid|API_KEY_INVALID|invalid api[ _-]?key|api key expired|permission[ _]denied|\b401\b|\b403\b/i;

/**
 * A turn the agent refused with a quota or rate limit. `retrySafe` says no tool
 * ran before the refusal, so the turn can run again on another account without
 * doing anything twice (spec/10 § Limits).
 */
export class AcpLimitError extends TurnFailedError {
  override readonly name = 'AcpLimitError';
  constructor(
    message: string,
    readonly retrySafe: boolean,
  ) {
    super(message, { kind: 'rate_limit', status: 'rejected' });
  }
}

export class AcpBackend implements Pick<SdkBackend, 'openChatSession'> {
  constructor(
    private readonly registry: AcpRegistry,
    private readonly clientVersion: string,
    /** What the agent said about the account a chat ran on: facts for its account state. */
    private readonly onAccount?: {
      /** Refused as signed out, or its key rejected, in Patch's words. */
      signedOut(accountId: string, reason: string): void;
      /** The agent completed a prompt on it. */
      worked(accountId: string): void;
    },
  ) {}

  async openChatSession(opts: SdkRunOptions): Promise<ProviderSession> {
    const parsed = parseAcpModel(opts.model);
    if (!parsed) throw new Error(`${opts.model ?? 'No model'} is not an ACP agent's model`);
    const agent = this.registry.agent(parsed.agentId);
    if (!agent)
      throw new TurnFailedError(
        `No ACP agent "${parsed.agentId}" is configured on this account.`,
        undefined,
      );
    const command = this.registry.command(agent);
    if (!command)
      throw new TurnFailedError(
        `${agent.label} is not installed on this host.`,
        undefined,
        false,
        true,
      );
    if (!loadsProject(opts.settingSources))
      throw new TurnFailedError(
        `${agent.label} loads a folder's own files and settings itself, so it does not start in ${opts.cwd}, which is not a trusted folder.`,
        undefined,
        false,
        true,
      );
    if (opts.fork) throw new Error(`${agent.label} cannot branch a chat`);
    const prior = decodeAcpSessionId(opts.resumeSessionId);
    if (opts.resumeSessionId && !prior)
      throw new Error(`Another provider's session cannot be resumed on ${agent.label}`);
    if (prior && prior.agentId !== agent.id)
      throw new Error(
        `This chat's session belongs to another ACP agent; ${agent.label} cannot continue it`,
      );
    return AcpSession.start(opts, {
      agent,
      command,
      env: {
        ...(await this.registry.env(agent, opts.accountId)),
        ...(opts.chatToken !== undefined ? { PATCH_CHAT_BEARER: opts.chatToken } : {}),
      },
      clientVersion: this.clientVersion,
      mcpServers: acpMcpServers(opts, agent.label),
      priorSessionId: prior?.nativeId,
      registry: this.registry,
      encodeSessionId: (nativeId) => encodeAcpSessionId(agent.id, nativeId),
      classify: (err, toolsRan) => {
        const failure = this.turnError(agent, err, toolsRan);
        if (failure instanceof AcpSignedOutError && opts.accountId !== undefined)
          this.onAccount?.signedOut(opts.accountId, failure.message);
        return failure;
      },
      worked: () => {
        if (opts.accountId !== undefined) this.onAccount?.worked(opts.accountId);
      },
    });
  }

  private turnError(agent: AcpAgentConfig, err: unknown, toolsRan: boolean): Error {
    if (isAuthError(err)) {
      this.registry.noteTurn(agent.id, { state: { state: 'signed_out' } });
      return new AcpSignedOutError(agent.label);
    }
    const said = (err as Error)?.message ?? String(err);
    if (!(err instanceof AcpClosedError) && REJECTED_KEY.test(said)) {
      this.registry.noteTurn(agent.id, { state: { state: 'signed_out' } });
      return new AcpSignedOutError(agent.label, said);
    }
    if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(said)) {
      this.registry.noteTurn(agent.id, { state: { state: 'limited' } });
      return new AcpLimitError(`${agent.label}: ${said}`, !toolsRan);
    }
    if (err instanceof TurnFailedError) return err;
    return new TurnFailedError(`${agent.label}: ${said}`, undefined);
  }
}

/**
 * The MCP servers the agent's session gets: Patch's own tools first, then the
 * host's enabled servers. ACP has no per-tool switch, so a Patch tool the
 * chat has switched off is left out of Patch's server, and a switched-off tool
 * of any other server is refused loudly rather than left on.
 */
export function acpMcpServers(
  opts: Pick<
    SdkRunOptions,
    'mcpServer' | 'chatToken' | 'extraMcpServers' | 'patchMcpOff' | 'disabledTools'
  >,
  label: string,
): Array<Record<string, unknown>> {
  if (!opts.mcpServer) return [];
  const patchOff: string[] = [];
  const unsupported: string[] = [];
  for (const id of new Set(opts.disabledTools ?? [])) {
    const m = /^mcp__patch__(.+)$/.exec(id);
    if (m) patchOff.push(m[1]!);
    else unsupported.push(id);
  }
  if (unsupported.length)
    throw new Error(
      `${label} cannot switch off these tools for this chat: ${unsupported.join(', ')}`,
    );
  const env = (e: Record<string, string>): Array<{ name: string; value: string }> =>
    Object.entries(e).map(([name, value]) => ({ name, value }));
  const servers: Array<Record<string, unknown>> = [];
  if (!opts.patchMcpOff) {
    let args = opts.mcpServer.args;
    if (patchOff.length) {
      const prev = args.find((a) => a.startsWith('--omit-tools='));
      const merged = [
        ...(prev ? prev.slice('--omit-tools='.length).split(',').filter(Boolean) : []),
        ...patchOff,
      ];
      args = [...args.filter((a) => a !== prev), `--omit-tools=${[...new Set(merged)].join(',')}`];
    }
    servers.push({
      name: 'patch',
      command: opts.mcpServer.command,
      args,
      // ACP does not say whether an agent passes its own environment to the servers it starts,
      // so the token goes in the one place the protocol does define. It is sent on the agent's
      // stdin, not in an argument list.
      env: env({
        ...opts.mcpServer.env,
        ...(opts.chatToken !== undefined ? { PATCH_CHAT_BEARER: opts.chatToken } : {}),
      }),
    });
  }
  for (const s of opts.extraMcpServers ?? []) {
    servers.push(
      'url' in s
        ? {
            type: 'http',
            name: s.name,
            url: s.url,
            headers: Object.entries(s.headers ?? {}).map(([name, value]) => ({ name, value })),
          }
        : { name: s.name, command: s.command, args: s.args, env: env(s.env) },
    );
  }
  return servers;
}

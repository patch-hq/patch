import { randomUUID } from 'node:crypto';
import { isEndpointModel } from '@patch/wire';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from './sdkBackend.js';
import { CodexAccounts } from './codexAccounts.js';
import { CodexSessions } from './codexSessions.js';
import type { CodexClient, RpcObject } from './codexClient.js';
import { DurableCodexProcess, recoverCodexProcess } from './codexDurable.js';
import { CodexSession } from './codexSession.js';
import { CodexTurnError, codexModelName, codexPermission } from './codexTranslate.js';
import { keepRunnerLog, retireTurn, turnDirFor } from './durableTurn.js';
import type { ProviderSession } from './providers/session.js';
import { runOverSession } from './providers/runOverSession.js';
import { toolsPromptForCodex } from './toolsPrompt.js';
import type { CodexEndpointLaunch, ModelEndpointRegistry } from './modelEndpoints.js';

/**
 * The Codex turn that holds item `itemId` on thread `threadId`, read through
 * Codex's own `thread/read`. A fork point the thread does not hold is an error:
 * forking anywhere else would quietly give the new branch the wrong context.
 */
export async function codexTurnHolding(
  client: { request(method: string, params: RpcObject): Promise<RpcObject> },
  threadId: string,
  itemId: string,
): Promise<string> {
  const snapshot = await client.request('thread/read', { threadId, includeTurns: true });
  const turns = (snapshot.thread?.turns ?? []) as RpcObject[];
  const turn = turns.find((t) => (t.items ?? []).some((i: RpcObject) => i.id === itemId));
  if (!turn || typeof turn.id !== 'string')
    throw new Error('The message to branch from is not in this Codex thread');
  return turn.id;
}

/**
 * Codex's `config.mcp_servers` for one turn: `patch` first, then
 * `opts.extraMcpServers` in list order — Claude Code's own discovered config
 * merged ahead of the host's enabled Settings → MCP list, the same set a
 * Claude chat on this host gets (`sdkBackend.ts` `buildSdkEnv`) — and gated the
 * same way: nothing at all when the caller configured no patch tools server.
 */
export function codexMcpServers(
  opts: Pick<SdkRunOptions, 'mcpServer' | 'extraMcpServers' | 'patchMcpOff' | 'disabledTools'>,
): Record<string, RpcObject> | undefined {
  if (!opts.mcpServer) return undefined;
  const servers: Record<string, RpcObject> = opts.patchMcpOff
    ? {}
    : { patch: { ...opts.mcpServer, enabled: true } };
  for (const s of opts.extraMcpServers ?? []) {
    servers[s.name] =
      'url' in s
        ? {
            url: s.url,
            enabled: true,
            ...(s.headers ? { http_headers: s.headers } : {}),
          }
        : { command: s.command, args: s.args, env: s.env, enabled: true };
  }
  for (const [server, tools] of codexDisabledMcpTools(opts.disabledTools).byServer) {
    if (servers[server]) servers[server] = { ...servers[server], disabled_tools: tools };
  }
  return servers;
}

/**
 * Splits a chat's exclusion list into what Codex can honour — MCP tools,
 * named `mcp__<server>__<tool>` and switched off per server with Codex's
 * `disabled_tools` — and `unsupported`, the native tool names Codex has no
 * switch for. Those stay a loud error rather than being dropped.
 */
export function codexDisabledMcpTools(disabledTools: readonly string[] | undefined): {
  byServer: Map<string, string[]>;
  unsupported: string[];
} {
  const byServer = new Map<string, string[]>();
  const unsupported: string[] = [];
  for (const id of new Set(disabledTools ?? [])) {
    const m = /^mcp__(.+?)__(.+)$/.exec(id);
    if (!m) {
      unsupported.push(id);
      continue;
    }
    byServer.set(m[1]!, [...(byServer.get(m[1]!) ?? []), m[2]!]);
  }
  return { byServer, unsupported };
}

export class CodexBackend implements SdkBackend {
  constructor(
    private accounts: CodexAccounts,
    readonly sessions: CodexSessions,
    /** The account's model endpoints; a chat on one runs with no Codex login. */
    private readonly endpoints?: ModelEndpointRegistry,
  ) {}

  /** One message answered on a session of its own. */
  async *run(opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> {
    yield* runOverSession(
      await this.openChatSession(opts),
      { localId: randomUUID(), uuid: randomUUID(), mode: 'normal', content: opts.prompt },
      opts.abortController.signal,
    );
  }

  /**
   * The chat's `codex app-server`, with its thread started or resumed, or the
   * one a previous host left running under its runner, taken over.
   */
  async openChatSession(opts: SdkRunOptions): Promise<ProviderSession> {
    codexPermission(opts.permissionMode);
    const { unsupported } = codexDisabledMcpTools(opts.disabledTools);
    if (unsupported.length)
      throw new Error(
        `Codex cannot switch off these tools for this chat: ${unsupported.join(', ')}`,
      );
    // A model endpoint (spec/02 § Provider adapters) runs as a custom model
    // provider of Codex's own, on no Codex login. Refused here, before a
    // process starts, when the endpoint is not configured.
    let endpoint: CodexEndpointLaunch | undefined;
    if (isEndpointModel(opts.model)) {
      if (!this.endpoints) throw new Error('This host has no model endpoints to run this chat on');
      endpoint = this.endpoints.codexLaunch(opts.model);
    }
    const prior = opts.resumeSessionId;
    // Patch never carries another provider's session into Codex (spec/04 §
    // Provider switches): a non-Codex prior here is a caller bug, refused
    // before it fails confusingly deep inside the RPC call.
    if (prior && !prior.startsWith('codex-')) {
      throw new Error('A session of another provider cannot be resumed with Codex');
    }
    const durable = this.durableFor(opts);
    // A process that is carried on keeps the account it started on.
    const accountId = endpoint
      ? undefined
      : durable?.attaching
        ? opts.durableTurn?.accountId
        : (
            await this.accounts
              .resolveChosen(
                opts.accountId,
                opts.model?.startsWith('openai/api/') ? 'apiKey' : 'chatgpt',
              )
              .catch((error: Error) => {
                throw new CodexTurnError(error.message, true);
              })
          ).accountId;
    const client =
      accountId === undefined
        ? await this.accounts.endpointProcessClient(endpoint!.env, durable)
        : await this.accounts.processClient(accountId, durable);
    try {
      const thread = durable?.attaching
        ? { id: durable.recovered!.threadId!, path: durable.recovered!.threadPath }
        : await this.openThread(client, opts, endpoint);
      this.sessions.begin(`codex-${thread.id}`, thread.path);
      return new CodexSession({
        client,
        durable,
        threadId: thread.id,
        chatId: opts.chatId,
        cwd: opts.cwd,
        model: endpoint ? endpoint.model : opts.model && codexModelName(opts.model),
        permissionMode: opts.permissionMode,
        onPermissionRequest: opts.onPermissionRequest,
        release: () => this.accounts.releaseClient(client),
        accountExhausted: () => {
          // An endpoint has no Codex login to mark.
          if (accountId === undefined) return;
          this.accounts.markExhausted(accountId);
          void this.accounts.refresh();
        },
      });
    } catch (error) {
      await this.accounts.releaseClient(client);
      throw error;
    }
  }

  /**
   * The runner this process goes under, or undefined when the host has none
   * configured. A reattach that cannot be carried on (the runner is lost, or
   * never recorded its thread) is dropped loudly and the process starts
   * fresh: nothing was handed to one that had no thread.
   */
  private durableFor(opts: SdkRunOptions): DurableCodexProcess | undefined {
    const req = opts.durableTurn;
    if (!req) return undefined;
    if (req.attach) {
      const dir = turnDirFor(req.config, req.chatId);
      const threadId = DurableCodexProcess.attachable(req)
        ? recoverCodexProcess(dir).threadId
        : undefined;
      if (!threadId) {
        req.log.warn(
          { chatId: req.chatId },
          'durable codex process: the previous process never recorded its thread; starting it again',
        );
        keepRunnerLog(dir, 'unrecoverable');
        retireTurn(dir);
        return new DurableCodexProcess({ ...req, attach: undefined });
      }
    }
    return new DurableCodexProcess(req);
  }

  private async openThread(
    client: CodexClient,
    opts: SdkRunOptions,
    endpoint: CodexEndpointLaunch | undefined,
  ): Promise<{ id: string; path: string | undefined }> {
    const config: RpcObject = { ...endpoint?.config };
    const mcpServers = codexMcpServers(opts);
    if (mcpServers) config.mcp_servers = mcpServers;
    const base = {
      model: endpoint ? endpoint.model : opts.model && codexModelName(opts.model),
      ...(endpoint ? { modelProvider: endpoint.modelProvider } : {}),
      cwd: opts.cwd,
      ...codexPermission(opts.permissionMode),
      config,
      ...(opts.systemPrompt ? { baseInstructions: opts.systemPrompt } : {}),
      ...(opts.toolsPrompt ? { developerInstructions: toolsPromptForCodex(opts.toolsPrompt) } : {}),
    };
    // A fork keeps everything through the entry the record names; Codex
    // forks at whole turns, so it keeps the turn that holds that entry.
    const point = opts.fork?.throughNativeId;
    const prior = opts.resumeSessionId;
    if (!prior || (opts.fork && point === null)) {
      const started = await client.request('thread/start', base);
      return { id: started.thread.id, path: started.thread.path };
    }
    const threadId = prior.slice(6);
    const lastTurnId =
      opts.fork && point ? await codexTurnHolding(client, threadId, point) : undefined;
    const response = await client.request(opts.fork ? 'thread/fork' : 'thread/resume', {
      ...base,
      threadId,
      path: this.sessions.providerPath(prior),
      ...(lastTurnId !== undefined ? { lastTurnId } : {}),
    });
    return { id: response.thread.id, path: response.thread.path };
  }
}

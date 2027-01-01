import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isEndpointModel } from '@patch/wire';
import { codexKeyGuardConfig, codexKeyGuardEnv, requireCodexKeyGuard } from './codexKeyGuard.js';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from './sdkBackend.js';
import { CodexAccounts } from './codexAccounts.js';
import { CodexSessions } from './codexSessions.js';
import {
  recoverCodexProcess,
  type CodexClient,
  type CodexRunner,
  type RpcObject,
} from './codexClient.js';
import { CodexSession } from './codexSession.js';
import { CODEX_SMALL_JOB, codexSmallJobThread } from './codexSmallJob.js';
import { loadsProject, projectFolder, upward } from './folderTrust.js';
import { CodexTurnError, codexModelName, codexPermission } from './codexTranslate.js';
import {
  keepRunnerLog,
  retireTurn,
  turnDirFor,
  inspectTurnDir,
  SUPPORTED_RUNNER_PROTOCOLS,
} from './durableTurn.js';
import { SessionRunner } from './providers/sessionRunner.js';
import type { ProviderSession } from './providers/session.js';
import { MCP_TOOL_TIMEOUT_MS } from './providers/claude/env.js';
import { runOverSession } from './providers/runOverSession.js';
import { toolsPromptForCodex } from './toolsPrompt.js';
import type { CodexEndpointLaunch, ModelEndpointRegistry } from './modelEndpoints.js';

/**
 * The Codex turn that holds item `itemId`. A fork point the thread does not
 * hold is an error: forking anywhere else would quietly give the new branch the
 * wrong context.
 */
export function codexTurnHolding(turns: readonly RpcObject[], itemId: string): string {
  const turn = turns.find((t) => (t.items ?? []).some((i: RpcObject) => i.id === itemId));
  if (!turn || typeof turn.id !== 'string')
    throw new Error('The message to branch from is not in this Codex thread');
  return turn.id;
}

/** The first of the turns a thread ends in that were refused unanswered: one that said or did anything stays. */
export function codexTurnToLeaveOut(
  turns: readonly RpcObject[],
  refused: readonly string[],
): string | undefined {
  const unanswered = (t: RpcObject) =>
    t.items.some((i: RpcObject) => refused.includes(i.clientId)) &&
    t.items.every((i: RpcObject) => i.type === 'userMessage');
  let first = turns.length;
  while (first > 0 && unanswered(turns[first - 1]!)) first--;
  return turns[first]?.id;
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
    : {
        patch: {
          ...opts.mcpServer,
          // Codex starts an MCP server with a short list of its own variables; this names one more to pass on.
          env_vars: ['PATCH_CHAT_BEARER'],
          // Whole seconds: the fraction of one is below what it reads.
          tool_timeout_sec: Math.floor(MCP_TOOL_TIMEOUT_MS / 1000),
          enabled: true,
        },
      };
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

/**
 * Codex's settings for a folder that is not trusted: no `.codex/` config, hooks or rules, no
 * `AGENTS.md`, and no skill list of its own, which would name the folder's whatever its trust. Given
 * on the command line: a thread's own config cannot mark a project, and the user's file may say trusted.
 */
export function codexUntrustedConfig(folder: string): string[] {
  const projects = upward(realpathSync.native(folder)).map(
    (dir) => `${JSON.stringify(dir)}={trust_level="untrusted"}`,
  );
  return [
    'project_doc_max_bytes=0',
    'skills.include_instructions=false',
    `projects={${projects.join(',')}}`,
  ];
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
    let said = '';
    for await (const env of runOverSession(
      await this.openChatSession(opts),
      { localId: randomUUID(), uuid: randomUUID(), mode: 'normal', content: opts.prompt },
      opts.abortController.signal,
    )) {
      if (env.type === 'assistant' && env.content) said = env.content;
      // Codex gives a schema's answer as the text of its last message.
      yield env.type === 'result' && opts.answerSchema
        ? { ...env, structured: JSON.parse(said) }
        : env;
    }
  }

  /**
   * The chat's `codex app-server`, with its thread started or resumed, or the
   * one a previous host left running under its runner, taken over.
   */
  async openChatSession(given: SdkRunOptions): Promise<ProviderSession> {
    const opts = given.inferenceProfile === undefined ? given : { ...given, ...CODEX_SMALL_JOB };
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
      endpoint = await this.endpoints.codexLaunch(opts.model);
    }
    const prior = opts.resumeSessionId;
    // Patch never carries another provider's session into Codex (spec/04 §
    // Provider switches): a non-Codex prior here is a caller bug, refused
    // before it fails confusingly deep inside the RPC call.
    if (prior && !prior.startsWith('codex-')) {
      throw new Error('A session of another provider cannot be resumed with Codex');
    }
    const runner = this.runnerFor(opts);
    // A process that is carried on keeps the account it started on.
    const accountId = endpoint
      ? undefined
      : runner?.durable.attaching
        ? opts.durableTurn?.accountId
        : await this.chosenAccount(opts);
    const chatEnv: Record<string, string> = {
      ...(opts.chatToken !== undefined ? { PATCH_CHAT_BEARER: opts.chatToken } : {}),
      ...codexKeyGuardEnv(),
    };
    const config = [
      ...(loadsProject(opts.settingSources) ? [] : codexUntrustedConfig(opts.cwd)),
      ...codexKeyGuardConfig(),
    ];
    const client =
      accountId === undefined
        ? await this.accounts.endpointProcessClient(
            { ...endpoint!.env, ...chatEnv },
            runner,
            config,
          )
        : await this.accounts.processClient(accountId, runner, chatEnv, config);
    try {
      if (!runner?.durable.attaching) await requireCodexKeyGuard(client, opts.cwd);
      const thread = runner?.durable.attaching
        ? { id: runner.recovered!.threadId!, path: runner.recovered!.threadPath }
        : await this.openThread(client, opts, endpoint);
      this.sessions.begin(`codex-${thread.id}`, thread.path);
      return new CodexSession({
        client,
        durable: runner?.durable,
        recovered: runner?.recovered,
        threadId: thread.id,
        chatId: opts.chatId,
        cwd: opts.cwd,
        skillFolder: projectFolder(opts),
        model: endpoint ? endpoint.model : opts.model && codexModelName(opts.model),
        outputSchema: opts.answerSchema,
        permissionMode: opts.permissionMode,
        onPermissionRequest: opts.onPermissionRequest,
        release: () => this.accounts.releaseClient(client),
        accountExhausted: (message, limit) => {
          if (accountId === undefined) return;
          this.accounts.refused(accountId, message, limit);
        },
      });
    } catch (error) {
      await this.accounts.releaseClient(client);
      throw error;
    }
  }

  /** The account the turn's gate chose, still held and connected. */
  private async chosenAccount(opts: SdkRunOptions): Promise<string> {
    const refused = (reason: string) => new CodexTurnError(reason, true);
    if (opts.accountId === undefined) throw refused('No OpenAI account was chosen for this turn');
    const kind = opts.model?.startsWith('openai/api/') ? 'apiKey' : 'chatgpt';
    try {
      return this.accounts.chosen(opts.accountId, kind);
    } catch (e) {
      throw refused((e as Error).message);
    }
  }

  /**
   * The runner this process goes under, or undefined when the host has none
   * configured. A reattach that cannot be carried on (the runner is lost, or
   * never recorded its thread) is dropped loudly and the process starts
   * fresh: nothing was handed to one that had no thread.
   */
  private runnerFor(opts: SdkRunOptions): CodexRunner | undefined {
    const req = opts.durableTurn;
    if (!req) return undefined;
    if (!req.attach) return { durable: new SessionRunner(req, 'codex') };
    const dir = turnDirFor(req.config, req.chatId, req.dirName);
    const disk = inspectTurnDir(dir);
    const recovered =
      disk !== undefined &&
      disk.state !== 'lost' &&
      SUPPORTED_RUNNER_PROTOCOLS.includes(disk.protocol)
        ? recoverCodexProcess(dir)
        : undefined;
    if (recovered?.threadId) return { durable: new SessionRunner(req, 'codex'), recovered };
    req.log.warn(
      { chatId: req.chatId },
      'durable codex process: the previous process never recorded its thread; starting it again',
    );
    keepRunnerLog(dir, 'unrecoverable');
    retireTurn(dir);
    return { durable: new SessionRunner({ ...req, attach: undefined }, 'codex') };
  }

  private async openThread(
    client: CodexClient,
    opts: SdkRunOptions,
    endpoint: CodexEndpointLaunch | undefined,
  ): Promise<{ id: string; path: string | undefined }> {
    const smallJob =
      opts.inferenceProfile && (await codexSmallJobThread(client, opts.inferenceProfile));
    const config: RpcObject = { ...smallJob?.config, ...endpoint?.config };
    const mcpServers = codexMcpServers(opts);
    if (mcpServers) config.mcp_servers = mcpServers;
    const base = {
      ...smallJob,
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
    const from = {
      ...base,
      threadId: prior.slice(6),
      path: this.sessions.pathIn(client.home, prior),
    };
    // Codex tells the turns of a thread linked in from another home only once it has opened it.
    let { thread } = await client.request('thread/resume', from);
    const lastTurnId = point ? codexTurnHolding(thread.turns, point) : undefined;
    const beforeTurnId = opts.leaveOut && codexTurnToLeaveOut(thread.turns, opts.leaveOut);
    if (lastTurnId !== undefined || beforeTurnId !== undefined)
      ({ thread } = await client.request('thread/fork', { ...from, lastTurnId, beforeTurnId }));
    return { id: thread.id, path: thread.path };
  }
}

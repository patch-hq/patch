import { homedir } from 'node:os';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { prompts } from '../../promptStore.js';
import { resolveClaudeExecutable } from '../../claudeExecutable.js';
import { setFolderTrustInChatConfig, spawnClaudeInGroup } from '../../claudeSpawn.js';
import { linkUserConfigIntoChatDir } from '../../claudeUserConfig.js';
import { loadsProject } from '../../folderTrust.js';
import { ClaudeRunner } from '../../durableTurn.js';
import { McpSupervisor, supervisorHooks } from '../../mcpSupervisor.js';
import { discoverSkills } from '../../projectSkills.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type {
  HookCallbackMatcher,
  Options,
  SDKUserMessage,
  SpawnedProcess,
  SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';

import { AnswerTool, SdkRunOptions, ToolCall } from '../../sdkBackend.js';
import { REPO_PLUGIN } from '../../chat/repoConfig.js';
import { claudeSettingsFiles } from '../../watchConfinement.js';

import { ProcessExit } from './limits.js';
import { buildSdkEnv, sdkFlagSettings } from './env.js';
import { MCP_CONFIG_FILE, splitMcpConfig, tempMcpConfig } from './mcpConfigFile.js';
import {
  buildCanUseTool,
  confineReadsHooks,
  detachRefusalHooks,
  hostKeyHooks,
  watchAskHooks,
  disallowedToolsFor,
  type LiveRun,
} from './permissions.js';

// Patch's only system-prompt content is the tools guidance it appends (`toolsPrompt.ts`,
// visible and editable in Settings: principles.md § No hidden prompt content).
// `includePartialMessages` makes the SDK emit `stream_event` text-delta partials
// → `assistant_delta` envelopes → live `chat.message_delta` fan-out.
export const SHARED_OPTS = {
  includePartialMessages: true as const,
  // Claude Code adds no MCP server of its own: a chat has Patch's `patch` server and the servers Settings shows (spec/02 § MCP server).
  strictMcpConfig: true as const,
};

/**
 * A five-word label must not pay for a complete Claude Code agent session.
 * Spread last so these invariants override the ordinary one-shot defaults.
 */
export const CLASSIFIER_SYSTEM_PROMPT = PROMPT_CATALOGUE.get('oneshot.system.classifier').default;

export const RESEARCH_SYSTEM_PROMPT = PROMPT_CATALOGUE.get('oneshot.system.research').default;

export const INVESTIGATOR_SYSTEM_PROMPT = PROMPT_CATALOGUE.get(
  'oneshot.system.investigator',
).default;

/** A profile's few tools are the whole of what it may do, so none of them asks. */
export const PROFILE_MODE = 'bypassPermissions';

const BARE_RUN = {
  skills: [],
  settingSources: [],
  thinking: { type: 'disabled' },
  effort: 'low',
  persistSession: false,
  includePartialMessages: false,
  mcpServers: {},
} satisfies Partial<Options>;

export function inferenceProfileOptions(opts: SdkRunOptions): Partial<Options> {
  if (opts.inferenceProfile === undefined) return {};
  // A classifier that may look at the working folder: read-only tools, bounded steps.
  if (opts.inferenceProfile === 'investigator') {
    return {
      ...BARE_RUN,
      tools: ['Read', 'Grep', 'Glob'],
      systemPrompt: prompts.text('oneshot.system.investigator'),
      maxTurns: 30,
    };
  }
  // Same bare run as a classifier, plus web search and a few turns to use it.
  if (opts.inferenceProfile === 'research') {
    return {
      ...BARE_RUN,
      tools: ['WebSearch', 'WebFetch'],
      systemPrompt: prompts.text('oneshot.system.research'),
      maxTurns: 8,
    };
  }
  const schema = opts.answerSchema;
  return {
    ...BARE_RUN,
    tools: [],
    systemPrompt: prompts.text(schema ? 'oneshot.system.answer' : 'oneshot.system.classifier'),
    // Claude Code asks once more for the field when the first reply left it out.
    maxTurns: schema ? 2 : 1,
    ...(schema ? { outputFormat: { type: 'json_schema', schema } } : {}),
  };
}

/**
 * The Claude Code binary every query runs, as `pathToClaudeCodeExecutable`
 * (spec/02 § Agent backends — "so a host runs the same `claude` the user runs").
 *
 * Resolved ONCE per process: it is a property of the host, not of a turn.
 * Absent, the option is omitted and the SDK says what it looked for — the
 * artifact carries the library, never the ~200 MB CLI, so there is nothing for
 * it to fall back to and nothing here should pretend otherwise.
 */
let claudeExecutable: string | undefined | null = null;

/** Resolve again on the next turn: Claude Code has just been installed or moved. */
export function forgetClaudeExecutable(): void {
  claudeExecutable = null;
}

/**
 * Set while this host is installing Claude Code. A turn that starts meanwhile
 * waits for it rather than running the SDK with no binary and failing into the
 * retry ladder ("Native CLI binary ... not found"). A failed install resolves
 * the gate too: the turn then runs and reports the SDK's own error.
 */
export let claudeInstallGate: Promise<void> | undefined;

/**
 * Run before every Claude turn: makes sure Claude Code is on this host, and
 * returns what to tell the user when it is not (a plain sentence), or
 * `undefined` when it is there. Set by the host, which owns the installer.
 */
export let claudeEnsure: (() => Promise<string | undefined>) | undefined;

export function setClaudeEnsure(fn: (() => Promise<string | undefined>) | undefined): void {
  claudeEnsure = fn;
}

export function setClaudeInstallGate(gate: Promise<void> | undefined): void {
  claudeInstallGate = gate;
}

function claudeExecutablePath(): string | undefined {
  if (claudeExecutable === null) {
    claudeExecutable = resolveClaudeExecutable({
      home: homedir(),
      pathEnv: process.env['PATH'] ?? '',
      override: process.env['CLAUDE_CODE_PATH'],
    });
  }
  return claudeExecutable;
}

/** SDK options shared by both run paths, including the host's CLI. */
export function hostOpts(
  opts: SdkRunOptions,
  durable?: ClaudeRunner,
  onPid?: (pid: number | undefined) => void,
  onExit?: (exit: ProcessExit) => void,
): {
  pathToClaudeCodeExecutable?: string;
  spawnClaudeCodeProcess: (spawnOpts: SpawnOptions) => SpawnedProcess;
} {
  const exe = claudeExecutablePath();
  // Own process group per claude, reaped whole: see claudeSpawn.ts. A durable
  // turn's runner does the same reaping on the far side of its socket.
  const spawnRaw = durable
    ? durable.spawn
    : (spawnOpts: SpawnOptions): SpawnedProcess =>
        spawnClaudeInGroup(spawnOpts, opts.onReapRefused, onPid);
  // How claude ended, however it was spawned: a cut stream is reported with it,
  // since "killed by SIGKILL" and "exited 1" point at different causes.
  const spawnClaudeCodeProcess = (spawnOpts: SpawnOptions): SpawnedProcess => {
    // A restricted process was given a copy as its folder was made.
    if (opts.patchHomeOnly === undefined) linkUserConfigIntoChatDir(spawnOpts.env);
    setFolderTrustInChatConfig(spawnOpts.env, spawnOpts.cwd, loadsProject(opts.settingSources));
    const proc = spawnRaw(spawnOpts);
    if (onExit) proc.once('exit', (code, signal) => onExit({ code, signal }));
    return proc;
  };
  return exe === undefined
    ? { spawnClaudeCodeProcess }
    : { pathToClaudeCodeExecutable: exe, spawnClaudeCodeProcess };
}

/**
 * The SDK options that turn a turn into the first turn of a FORKED session
 * (spec/04 § Branching): resume the parent transcript only up to the shared
 * prefix (`resumeSessionAt`) and land the turn in a new session (`forkSession`)
 * rather than appending to the parent. Empty when this is an ordinary turn.
 */
export function forkOptsFor(opts: SdkRunOptions): Record<string, unknown> {
  // A new session (fresh, or forked) takes the id the caller chose for it.
  const chosen =
    opts.newSessionId !== undefined && (opts.fork || opts.resumeSessionId === undefined)
      ? { sessionId: opts.newSessionId }
      : {};
  // Nothing to fork from when nothing is resumed (an edit of the first message).
  if (!opts.fork || opts.resumeSessionId === undefined) return chosen;
  return {
    forkSession: true,
    ...chosen,
    ...(opts.fork.throughNativeId !== null ? { resumeSessionAt: opts.fork.throughNativeId } : {}),
  };
}

type Loads = Pick<SdkRunOptions, 'folderHeld' | 'patchHomeOnly'>;

/**
 * Whether outside content may have written what claude would load now: its folder is held, or the process is
 * a restricted one, which can write its own config dir.
 */
const loadsNoMore = ({ folderHeld, patchHomeOnly }: Loads): boolean =>
  patchHomeOnly !== undefined || folderHeld?.() === true;

/** Has claude read its plugins and skills again, and with them the folder's servers. */
export async function reloadPlugins(
  loads: Loads,
  query: { reloadPlugins(): Promise<unknown> },
): Promise<void> {
  if (!loadsNoMore(loads)) await query.reloadPlugins();
}

const toldOfCalls = (called: (call: ToolCall) => void): HookCallbackMatcher[] => [
  {
    hooks: [
      async (input) => {
        called(input as unknown as ToolCall);
        return {};
      },
    ],
  },
];

/**
 * The SDK `hooks` option for an agent process: `reload` at each tool boundary, so a skill changed
 * mid-turn is seen by the next step; the refusals of the host's keys and of detaching; the MCP supervisor's
 * when there is one; and no change of settings once it `loadsNoMore`. That refuses the user's own too: after
 * any change it takes, claude reads every settings file again.
 */
export function agentHooks(
  reload: () => Promise<void>,
  sup: McpSupervisor | undefined,
  currentMode: () => NonNullable<SdkRunOptions['permissionMode']>,
  settingsFiles: () => string[],
  opts: Pick<
    SdkRunOptions,
    'confineReadsTo' | 'patchHomeOnly' | 'configDir' | 'memory' | 'folderHeld'
  > = {},
): { hooks: Record<'PreToolUse' | 'PostToolBatch' | 'ConfigChange', HookCallbackMatcher[]> } {
  const { confineReadsTo } = opts;
  const called = opts.memory?.called;
  const supervised = sup === undefined ? undefined : supervisorHooks(sup);
  return {
    hooks: {
      PreToolUse: [
        ...hostKeyHooks(opts),
        ...detachRefusalHooks(),
        ...watchAskHooks(currentMode, settingsFiles),
        ...(confineReadsTo !== undefined ? confineReadsHooks(confineReadsTo) : []),
        ...(called !== undefined ? toldOfCalls(called) : []),
        ...(supervised?.PreToolUse ?? []),
      ],
      PostToolBatch: [
        {
          hooks: [
            async () => {
              await reload();
              return {};
            },
          ],
        },
        ...(supervised?.PostToolBatch ?? []),
      ],
      ConfigChange: [
        { hooks: [async () => (loadsNoMore(opts) ? { decision: 'block' as const } : {})] },
      ],
    },
  };
}

/**
 * A bare string, or one user turn: when images ride along (image + text
 * blocks), or when the turn's message has a chosen id (`promptId`).
 */
export function oneShotPrompt(opts: SdkRunOptions): string | AsyncIterable<SDKUserMessage> {
  const images = opts.images ?? [];
  if (images.length === 0 && opts.promptId === undefined) return opts.prompt;
  const turn = {
    type: 'user',
    message: {
      role: 'user',
      content:
        images.length === 0
          ? opts.prompt
          : [
              ...images.map((i) => ({
                type: 'image',
                source: { type: 'base64', media_type: i.mediaType, data: i.data },
              })),
              { type: 'text', text: opts.prompt },
            ],
    },
    parent_tool_use_id: null,
    session_id: '',
    // Claude Code keeps a caller's uuid as the message's own id in its session,
    // which is what `resumeSessionAt` addresses.
    ...(opts.promptId !== undefined ? { uuid: opts.promptId } : {}),
  } as SDKUserMessage;
  return (async function* () {
    yield turn;
  })();
}

/**
 * The skills on disk that the process's `init` message does not list as slash
 * commands: a process that read its skill list before a skill was added. Empty
 * when the message is not an `init` or carries no `slash_commands`.
 */
export function skillsMissingFromInit(msg: unknown, folder: string | undefined): string[] {
  if (typeof msg !== 'object' || msg === null) return [];
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'system' || m['subtype'] !== 'init') return [];
  const listed = m['slash_commands'];
  if (!Array.isArray(listed)) return [];
  return discoverSkills(folder)
    .map((s) => s.name)
    .filter((n) => !listed.includes(n));
}

/**
 * The in-process tool server for `AnswerTool`, as SDK options. Listed and
 * allowed, never acted on: the handler only acknowledges, since the call itself
 * is what the caller reads.
 */
export async function answerToolOptions(tool: AnswerTool | undefined): Promise<Partial<Options>> {
  if (tool === undefined) return {};
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } =
    await import('@modelcontextprotocol/sdk/types.js');
  const server = new McpServer({ name: tool.server, version: '1.0.0' });
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: tool.name,
        description: tool.description,
        inputSchema: { type: 'object' as const, ...tool.inputSchema },
      },
    ],
  }));
  server.server.setRequestHandler(CallToolRequestSchema, (req) => {
    const answer = tool.reply?.(req.params.arguments) ?? {
      text: prompts.text('goal.verdict.ack'),
      isError: false,
    };
    return {
      content: [{ type: 'text' as const, text: answer.text }],
      ...(answer.isError ? { isError: true } : {}),
    };
  });
  return {
    allowedTools: [`mcp__${tool.server}__${tool.name}`],
    mcpServers: { [tool.server]: { type: 'sdk', name: tool.server, instance: server } },
  };
}

/**
 * The SDK's `systemPrompt` option for this run.
 *
 * `toolsPrompt` is patch's own tool guidance and must ADD to the prompt in
 * force, never replace it: the SDK's preset form carries `append` for exactly
 * this, and a bare string would drop the harness prompt the agent depends on.
 * With a per-host override in play there is no preset to append to, so the two
 * are concatenated instead — the override still wins the parts it names.
 */
type SdkSystemPrompt = NonNullable<Options['systemPrompt']>;

export function systemPromptOption(opts: SdkRunOptions): { systemPrompt?: SdkSystemPrompt } {
  const { systemPrompt, toolsPrompt } = opts;
  if (!toolsPrompt) return systemPrompt ? { systemPrompt } : {};
  if (systemPrompt) return { systemPrompt: `${systemPrompt}\n\n${toolsPrompt}` };
  return { systemPrompt: { type: 'preset', preset: 'claude_code', append: toolsPrompt } };
}

/**
 * A run that keeps the folder's settings out: no `.mcp.json`, its CLAUDE.md files through the
 * added directory (`buildSdkEnv` turns that on), and its skills through the plugin.
 */
function repoKeptOut(opts: SdkRunOptions): Partial<Options> {
  if (opts.repoPlugin === undefined) return {};
  return {
    strictMcpConfig: true,
    additionalDirectories: [opts.cwd],
    plugins: [{ type: 'local', path: opts.repoPlugin }],
    ...(Array.isArray(opts.skills)
      ? { skills: opts.skills.flatMap((s) => [s, `${REPO_PLUGIN}:${s}`]) }
      : {}),
  };
}

/** What a process's query options need beyond the run's own settings. */
export interface QueryOptionsContext {
  /** `buildSdkEnv(opts)` and `sdkFlagSettings(opts)`, taken before anything starts so a refused run never spawns. */
  built: ReturnType<typeof buildSdkEnv>;
  settings: ReturnType<typeof sdkFlagSettings>;
  live: LiveRun;
  /** The message the resumed session is reopened at, when not its last. */
  resumeAt?: string | undefined;
  durable: ClaudeRunner | undefined;
  sup: McpSupervisor | undefined;
  onExit: (exit: ProcessExit) => void;
  reloadSkills: () => Promise<void>;
}

/** The SDK options for one agent process: shared by a one-shot run and a chat's long-lived session. */
export async function claudeQueryOptions(
  opts: SdkRunOptions,
  ctx: QueryOptionsContext,
): Promise<Options> {
  const { env, mcpServers } = ctx.built;
  const answer = await answerToolOptions(opts.answerTool);
  const mcp = mcpServers === undefined ? undefined : splitMcpConfig(mcpServers);
  const temp = mcp?.file && !ctx.durable ? tempMcpConfig(mcp.file) : undefined;
  const mcpFile = mcp?.file ? (temp?.file ?? ctx.durable!.keep(MCP_CONFIG_FILE, mcp.file)) : '';
  return {
    cwd: opts.cwd,
    abortController: opts.abortController,
    resume: opts.resumeSessionId,
    ...forkOptsFor(opts),
    ...(ctx.resumeAt !== undefined ? { resumeSessionAt: ctx.resumeAt } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.maxBudgetUsd !== undefined ? { maxBudgetUsd: opts.maxBudgetUsd } : {}),
    ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
    permissionMode: ctx.live.mode,
    ...(opts.onPermissionRequest
      ? { canUseTool: buildCanUseTool(opts.onPermissionRequest, () => ctx.live.mode) }
      : {}),
    ...SHARED_OPTS,
    ...hostOpts(opts, ctx.durable, undefined, (exit) => {
      temp?.remove();
      ctx.onExit(exit);
    }),
    ...(mcpFile ? { extraArgs: { 'mcp-config': mcpFile } } : {}),
    ...agentHooks(
      ctx.reloadSkills,
      ctx.sup,
      () => ctx.live.mode,
      () => claudeSettingsFiles(opts.cwd, opts.configDir),
      opts,
    ),
    ...(opts.tools !== undefined ? { tools: opts.tools } : {}),
    ...(opts.maxTurns !== undefined ? { maxTurns: opts.maxTurns } : {}),
    disallowedTools: disallowedToolsFor(opts),
    env,
    ...systemPromptOption(opts),
    ...(opts.skills !== undefined ? { skills: opts.skills } : {}),
    settings: ctx.settings,
    ...(opts.settingSources !== undefined ? { settingSources: opts.settingSources } : {}),
    ...repoKeptOut(opts),
    ...inferenceProfileOptions(opts),
    ...answer,
    ...(opts.allowedTools !== undefined || answer.allowedTools !== undefined
      ? { allowedTools: [...(opts.allowedTools ?? []), ...(answer.allowedTools ?? [])] }
      : {}),
    ...(mcp !== undefined || answer.mcpServers !== undefined
      ? { mcpServers: { ...mcp?.inline, ...answer.mcpServers } }
      : {}),
  };
}

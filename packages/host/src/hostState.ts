// Persisted per-host state (spec/02 § Host identity, § Permission mode,
// § Agent backends; spec/04 § Folders).
//
// Everything a surface can CHANGE about a host has to outlive that
// host's process, or the change silently reverts the next time the host
// restarts — indistinguishable from an edit that never saved. One small JSON
// file at `<patchHome>/host.json`, written atomically (temp + fsync + rename).
//
// NO FALLBACK: a corrupt file throws rather than being silently reset — losing
// the user's designated project roots without saying so is worse than failing
// to boot with the reason on stderr.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AutoJobSettings,
  LimitBehaviour,
  McpServerList,
  PromptOverrides,
  PermissionMode,
  ToolGroup,
  TtsBackendId,
} from '@patch/wire';
import type { Logger } from 'pino';

const HostStateFile = z
  .object({
    /** User-editable label (`host.rename`). Absent until renamed. */
    hostName: z.string().min(1).optional(),
    /** This host's DEFAULT permission mode (`host.settings`). */
    permissionModeDefault: PermissionMode.optional(),
    /** Does the server have this host running the Manager (`host.set_manager`)? */
    runsManager: z.boolean().optional(),
    /**
     * The last change of the Manager's home this host acted on
     * (`host.manager_handover`), so the same one told twice is acted on once.
     */
    managerEpoch: z.number().int().nonnegative().optional(),
    /**
     * The model this host's next model-less spawn runs on — the ACCOUNT's
     * `defaultModel`, mirrored down by the server (`host.settings`).
     *
     * Persisted so a host that restarts before the server's first push still
     * knows it. What this replaced (`lastUsedModel`) was DERIVED — the model of
     * whatever chat last ran here — so one cheap-model chat silently moved every
     * later model-less spawn onto it, unattended jobs included.
     */
    defaultModel: z.string().min(1).optional(),
    /** User-designated project roots (`host.folder_add` / `host.folder_remove`). */
    folderRoots: z.array(z.string().min(1)).optional(),
    /**
     * The recent folders last published (most recent first). The folder list is
     * built from chats, and a chat nothing has opened is not in memory, so the
     * list is kept here and merged with what the loaded chats say.
     */
    recentFolders: z.array(z.string().min(1)).optional(),
    /** Optional components installed on this host, by id. */
    installedComponents: z.array(z.string().min(1)).optional(),
    /**
     * Currently selected Kokoro TTS voice (`host.settings` → `kokoroVoice`).
     * Absent means use the sidecar's own default ('af_heart').
     */
    kokoroVoice: z.string().min(1).optional(),
    /** Speech engine and each non-Kokoro engine's voice (`host.settings`). Absent = Kokoro. */
    ttsBackend: TtsBackendId.optional(),
    elevenLabsVoice: z.string().min(1).optional(),
    openaiVoice: z.string().min(1).optional(),
    geminiVoice: z.string().min(1).optional(),
    deepgramVoice: z.string().min(1).optional(),
    deepinfraKokoroVoice: z.string().min(1).optional(),
    deepinfraChatterboxVoice: z.string().min(1).optional(),
    deepinfraOrpheusVoice: z.string().min(1).optional(),
    deepinfraInworldVoice: z.string().min(1).optional(),
    cartesiaVoice: z.string().min(1).optional(),
    googleNeural2Voice: z.string().min(1).optional(),
    googleChirp3Voice: z.string().min(1).optional(),
    elevenLabsModel: z.string().min(1).optional(),
    elevenLabsSpeechModel: z.string().min(1).optional(),
    /**
     * How many user messages between auto-regen of the chat name
     * (`host.settings` → `chatNameInterval`). `0` disables periodic regen.
     * Absent means 0 (initial message only, the old behaviour).
     */
    chatNameInterval: z.number().int().nonnegative().optional(),
    /**
     * The Manager's bounded context window (`host.settings` →
     * `managerContextWindow`, spec/06 § Bounded context). Absent means
     * the host's own generous built-in default stands.
     */
    managerContextWindow: z.number().int().positive().optional(),
    /**
     * The last `managerPrompt` and `managerFolder` the server sent (spec/06 §
     * Manager prompt and folder), so a Manager turn before the next snapshot
     * still has them. Absent until the first one.
     */
    managerPrompt: z.string().min(1).optional(),
    managerFolder: z.string().optional(),
    /**
     * The goal judge's settings (`shared` → `goalGuidance`, `goalModel`,
     * `goalStringency`, spec/04 § Goals), kept so a host that restarts before the
     * server's first push still judges goals the way Settings says. Absent means
     * the built-in defaults stand.
     */
    goalGuidance: z.string().optional(),
    watchCheckInPrompt: z.string().min(1).optional(),
    watchCheckInMinutes: z.number().int().positive().optional(),
    goalModel: z.string().min(1).optional(),
    goalStringency: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    /**
     * Whether this host automatically retries a turn blocked by a Claude API
     * usage/rate limit. When true the host parks the pending user message and
     * re-queues it once the limit resets (or after a 60-second backoff).
     */
    autoJobs: AutoJobSettings.optional(),
    autoResumeRateLimit: z.boolean().optional(),
    /** The shared `limitBehaviour` as last applied (spec/10 § When an account hits a limit). */
    limitBehaviour: LimitBehaviour.optional(),
    /** Whether this host installs a published build on its own (shared `autoUpdateHosts`). */
    autoUpdateHosts: z.boolean().optional(),
    /**
     * Written only by a rollback, for older builds that skip a version they remember
     * trying. Nothing here reads it; delete with those builds.
     */
    lastAutoUpdateAttempt: z.string().min(1).optional(),
    /**
     * Whether an unanswered `AskUserQuestion` on this host expires
     * (`host.settings` → `questionExpiry`), and the window in seconds it is
     * given. Absent means the host's own default: on, at
     * `QUESTION_EXPIRY_SECONDS_DEFAULT`.
     */
    questionExpiry: z.boolean().optional(),
    questionExpirySeconds: z.number().int().positive().optional(),
    /** The text an expired question tells the agent; absent means the default. */
    questionExpiredPrompt: z.string().min(1).optional(),
    /**
     * Per-host system prompt override passed to the SDK query's `systemPrompt`
     * option. Empty string means cleared (use SDK default). Absent means no
     * override (Task 3).
     */
    harnessSystemPrompt: z.string().optional(),
    /**
     * Per-host override of the built-in patch-tools guidance appended to the
     * system prompt. Absent means the built-in default; empty string means the
     * user turned it off.
     */
    harnessToolsPrompt: z.string().optional(),
    /** Edits of Patch tools' descriptions (`shared` → `toolPromptOverrides`). */
    toolPromptOverrides: z.record(z.string(), z.string()).optional(),
    /** The user's edits of Patch's prompts, by catalogue id (`shared` → `promptOverrides`). */
    promptOverrides: PromptOverrides.optional(),
    /** The small-job model list (shared `smallJobModels`); absent until the first snapshot. */
    smallJobModels: z.array(z.string().min(1)).min(1).optional(),
    /**
     * The speech-to-text engine the host runs (the account's `voiceConfig.speechToText`;
     * `off` when this host cannot run it). Absent until settings arrive. `mock` is not a
     * user choice: only a test fixture writes it.
     */
    speechBackend: z
      .enum(['off', 'groq', 'elevenlabs', 'deepgram', 'local', 'parakeet', 'mock'])
      .optional(),
    /**
     * Per-host skills to enable on every turn (`skills` SDK option). `'all'`
     * enables every discovered skill; an array enables only the named skills.
     * Absent means no override (Task 3).
     */
    harnessSkills: z.union([z.array(z.string().min(1)), z.literal('all')]).optional(),
    /**
     * Whether Claude Code's own persistent memory is enabled on this host
     * (spec/14 § Agent behavior). Absent means never explicitly set — the
     * host defaults it to `false`.
     */
    harnessMemoryEnabled: z.boolean().optional(),
    /** LEGACY — the retired Browser tools toggle; read by nothing. Kept so an old file does not warn. */
    harnessBrowserToolsEnabled: z.boolean().optional(),
    /**
     * The account's MCP servers (`mcpServers.ts`), as of the last snapshot. On a
     * host from before they were shared this is the host's own list, handed to
     * the account once (`handedOff`).
     */
    harnessMcpServers: McpServerList.optional(),
    /** Whether what this host kept to itself has been handed to the account (`host.handoff`). */
    handedOff: z.boolean().optional(),
    /**
     * Remote MCP servers, by URL, that named an entry of this host's retired
     * `secrets.json` for their token. The token goes to the account once, then
     * this is emptied (`handoff.ts`).
     */
    mcpTokenSecrets: z.record(z.string().url(), z.string().min(1)).optional(),
    /** The top-level keys of `~/.claude/settings.json` the account's text last wrote, so it knows what it may remove. */
    claudeSettingsManagedKeys: z.array(z.string()).optional(),
    /** Whether Patch's own tools server is wired into chats. Absent means on. */
    patchMcpEnabled: z.boolean().optional(),
    /** Whether the host holds system sleep off on AC power between turns. Absent means on. */
    keepAwakeOnAc: z.boolean().optional(),
    /** Patch's own voice tool groups switched off for the voice (Settings → MCP). */
    voiceToolGroupsOff: z.array(ToolGroup).optional(),
    /** Patch's own tool groups switched off for every chat's agent (Settings → Tools). */
    agentToolGroupsOff: z.array(ToolGroup).optional(),
    /**
     * LEGACY — the retired CLAUDE.md toggle. The shipped Manager/
     * Speakers CLAUDE.md now always loads; a persisted `false` is ignored
     * (and logged once) rather than honoured, and nothing writes this any
     * more. Kept in the schema so an old file does not warn.
     */
    harnessClaudeMdEnabled: z.boolean().optional(),
    /**
     * Computer use — the coordinate `patch_browser_mouse` / `patch_browser_key`
     * tools — is off until the user says otherwise: each chat's first use asks
     * Deny / Allow / Always allow. Always allow lands here. Absent means never
     * granted.
     */
    computerUseAlwaysAllowed: z.boolean().optional(),
  })
  // NOT `.strict()`, deliberately. An unknown key is a file written by a
  // DIFFERENT VERSION of this host — a rollback, or a field that has since
  // been retired — and it is stripped with a warning rather than refused.
  //
  // It used to be strict, and that took the whole host down: retiring
  // `lastUsedModel` meant every host on a host whose `host.json` still
  // carried it threw `Unrecognized key(s)` inside the HostStateStore
  // constructor, before anything was listening, and crash-looped. A field a
  // host does not understand is not a reason to refuse to run — and refusing
  // is worse than ignoring, because a host that will not boot cannot be
  // reached to be fixed.
  //
  // A key that is PRESENT but has an invalid VALUE still throws, which is the
  // case the strictness was actually for: silently resetting a user's
  // designated project roots is worse than failing with the reason on stderr.
  .passthrough();
export type HostStateFile = z.infer<typeof HostStateFile>;

/** Keys this host knows, so a stripped one can be named in the warning. */
const KNOWN_HOST_STATE_KEYS = new Set(Object.keys(HostStateFile.shape));

/**
 * A remote MCP server saved with a `tokenSecret` (an entry of this host's retired
 * secrets.json) loses the name from the server and keeps it, by URL, in
 * `mcpTokenSecrets` for the handoff to read.
 */
function migrateMcpTokenSecrets(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const state = raw as { harnessMcpServers?: unknown; mcpTokenSecrets?: Record<string, string> };
  if (!Array.isArray(state.harnessMcpServers)) return raw;
  for (const s of state.harnessMcpServers as Record<string, unknown>[]) {
    if (typeof s !== 'object' || s === null || !('tokenSecret' in s)) continue;
    if (typeof s['tokenSecret'] === 'string' && typeof s['url'] === 'string') {
      state.mcpTokenSecrets = { ...state.mcpTokenSecrets, [s['url']]: s['tokenSecret'] };
    }
    delete s['tokenSecret'];
  }
  return raw;
}

/**
 * An MCP server saved before its Voice switch was stored has no `voice`. It was
 * on for the voice then (the switch defaulted on), so it is written as on, and
 * said so — otherwise the host refuses to start after the update.
 */
function migrateMcpVoice(
  raw: unknown,
  path: string,
  logger: Pick<Logger, 'warn'> | undefined,
): unknown {
  if (typeof raw !== 'object' || raw === null) return raw;
  const servers = (raw as { harnessMcpServers?: unknown }).harnessMcpServers;
  if (!Array.isArray(servers)) return raw;
  const filled: string[] = [];
  for (const s of servers) {
    if (typeof s === 'object' && s !== null && !('voice' in s)) {
      (s as Record<string, unknown>)['voice'] = true;
      filled.push(String((s as { name?: unknown }).name));
    }
  }
  if (filled.length > 0) {
    logger?.warn(
      { path, servers: filled },
      'host state: MCP servers saved before the Voice switch was stored, set to voice on (what they were)',
    );
  }
  return raw;
}

export class HostStateStore {
  private readonly path: string;
  private state: HostStateFile;

  constructor(patchHome: string, logger?: Pick<Logger, 'warn'>) {
    this.path = join(patchHome, 'host.json');
    if (existsSync(this.path)) {
      const raw = HostStateFile.parse(
        migrateMcpTokenSecrets(
          migrateMcpVoice(JSON.parse(readFileSync(this.path, 'utf8')), this.path, logger),
        ),
      );
      // Drop what this version does not know, and SAY which — a key silently
      // carried forward would be written back on the next update, and a key
      // silently dropped is a setting that stopped applying with no trace.
      const unknown = Object.keys(raw).filter((k) => !KNOWN_HOST_STATE_KEYS.has(k));
      if (unknown.length > 0) {
        logger?.warn(
          { path: this.path, keys: unknown },
          'host state: keys this host does not know, ignored (written by another version)',
        );
        for (const k of unknown) delete (raw as Record<string, unknown>)[k];
      }
      this.state = raw;
    } else {
      this.state = {};
    }
  }

  get(): HostStateFile {
    return { ...this.state };
  }

  /** Merge a patch and persist. `undefined` values are left untouched. */
  update(patch: HostStateFile): void {
    this.state = { ...this.state, ...patch };
    this.flush();
  }

  private flush(): void {
    const tmp = `${this.path}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    const fd = openSync(tmp, 'r');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, this.path);
  }
}

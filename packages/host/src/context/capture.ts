// Recording what a chat's agent was handed (BUILD-PLAN § 2, part 3B).
//
// A turn gathers what Patch itself built (the appended prompt's pieces, the tool edits, the MCP list)
// at the moment it assembles the provider's options; Claude Code's `init` message adds what it loaded
// itself. The result is one manifest, written as a `chat.context` event only when it differs from the
// last one for the chat. Text goes into the content store once and is served by hash on request.
//
// NO FALLBACK: a part that cannot be captured is an item that says so with the error; a capture that
// fails as a whole is a manifest whose `error` is set. Nothing here ever reports an empty success,
// and nothing here throws into the turn that is being recorded.

import { join } from 'node:path';
import {
  agentDisabledToolIds,
  providerForModel,
  type ProviderId,
  type ContextManifest,
} from '@patch/wire';
import type { AppendedPiece } from '../chat/appendedPrompt.js';
import { joinAppended } from '../chat/appendedPrompt.js';
import type { ChatPart } from '../chat/context.js';
import type { TurnRun } from '../chat/turnRun.js';
import { chatDirOf, patchHomeOf } from '../meta.js';
import { chatClaudeDir } from '../claudeSessionStore.js';
import { mcpServerInstructions } from '../mcpClient.js';
import { discoverSkills, skillCatalogueText } from '../projectSkills.js';
import type { ExtraMcpServer } from '../providers/claude/env.js';
import { DISALLOWED_NATIVE_TOOLS } from '../providers/claude/permissions.js';
import type { SdkRunOptions } from '../sdkBackend.js';
import { harnessTraitsForModel } from '../harnesses.js';
import { readUserFiles, realClaudeConfigDir } from './files.js';
import {
  buildManifest,
  manifestHash,
  parseInit,
  type Built,
  type CaptureInputs,
  type ContextUsage,
  type McpServerListing,
  type ParsedInit,
} from './manifest.js';
import { ContextStore, sha256, type JudgeRulingRecord } from './store.js';

export type ContextCaptureHost = ChatPart<'chatLog' | 'harnessConfig' | 'events' | 'metaStore'>;

/** What a turn hands over when it has assembled the provider's options. */
export interface TurnCapture {
  options: SdkRunOptions;
  /** The appended prompt as pieces: `joinAppended` of these is what `options.toolsPrompt` carries. */
  pieces: readonly AppendedPiece[];
  /** The user's edits of the Patch tools' text, as validated for this turn. */
  toolEdits: Readonly<Record<string, string>>;
}

/** What the goal judge was asked, as the evaluator reports it just before it asks. */
export interface JudgeAsked {
  model: string;
  strictness: string;
  prompt: string;
  tools: string[];
}

interface PerChat {
  base: CaptureInputs;
  /** Claude: the process's `init`, once seen. */
  init: ParsedInit | undefined;
}

function listing(options: SdkRunOptions): McpServerListing[] {
  const out: McpServerListing[] = [];
  if (options.mcpServer && options.patchMcpOff !== true) {
    out.push({
      name: 'patch',
      owner: 'patch',
      transport: 'stdio',
      where: [options.mcpServer.command, ...options.mcpServer.args].join(' '),
    });
  }
  const extras: ExtraMcpServer[] = options.extraMcpServers ?? [];
  for (const s of extras) {
    // The address, never the credentials: headers and env are left out on purpose.
    out.push(
      'url' in s
        ? { name: s.name, owner: 'third_party', transport: 'http', where: s.url }
        : {
            name: s.name,
            owner: 'third_party',
            transport: 'stdio',
            where: [s.command, ...s.args].join(' '),
          },
    );
  }
  return out;
}

export class ContextCapture {
  readonly store: ContextStore;
  private readonly chats = new Map<string, PerChat>();

  constructor(
    private readonly host: ContextCaptureHost,
    store?: ContextStore,
  ) {
    this.store =
      store ?? new ContextStore(join(patchHomeOf(host.metaStore), 'context'), host.logger);
    // Whatever a crash left unreferenced goes now, not at some later release.
    try {
      this.store.gc();
    } catch (err) {
      host.logger.error(
        { err: (err as Error).message },
        'context store: start-up collection failed',
      );
    }
  }

  /**
   * The turn has assembled its options. A provider with no start-up report to wait for has its
   * manifest written now; one that reports waits for that, unless the process already gave it.
   */
  turnStarted(run: TurnRun, input: TurnCapture): void {
    if (!run.policy.settlesChat) return;
    const { chatId } = run;
    const provider = providerForModel(input.options.model);
    try {
      const base = this.gather(provider, input, chatId);
      const prior = this.chats.get(chatId);
      const init = base.traits.reportsInit ? prior?.init : undefined;
      this.chats.set(chatId, { base, init });
      // A provider that reports its start-up is waited for; the rest have nothing more to add.
      if (!base.traits.reportsInit || init !== undefined) this.publish(run, base, init);
    } catch (err) {
      this.failed(run, provider, err);
    }
  }

  /** A message from the provider's stream: a start-up report (Claude Code's `init`) completes the manifest. */
  noteMessage(run: TurnRun, raw: unknown): void {
    if (!run.policy.settlesChat) return;
    if (typeof raw !== 'object' || raw === null) return;
    const m = raw as Record<string, unknown>;
    if (m['type'] !== 'system' || m['subtype'] !== 'init') return;
    const entry = this.chats.get(run.chatId);
    if (!entry?.base.traits.reportsInit) return;
    // The provider's own start-up report, or why it cannot be read.
    entry.init = parseInit(raw);
    try {
      this.publish(run, entry.base, entry.init);
    } catch (err) {
      this.failed(run, entry.base.provider, err);
    }
  }

  /** What the manifest needs from this turn, read now. Throws only for what cannot be a section. */
  private gather(provider: ProviderId, input: TurnCapture, chatId: string): CaptureInputs {
    const { options, pieces } = input;
    const { context: traits } = harnessTraitsForModel(options.model);
    // The text each provider is actually sent: some change it on the way (Codex drops sentences that are Claude Code's).
    const sent = pieces.map((p) => ({ id: p.id, text: traits.sentText(p.text) }));
    const expected = options.toolsPrompt === undefined ? '' : traits.sentText(options.toolsPrompt);
    // The manifest is built from the pieces, so they must add up to what the provider is sent.
    if (joinAppended(sent) !== expected) {
      throw new Error('the appended prompt pieces do not add up to the text the provider is sent');
    }
    const reads = traits.loadsUserFiles
      ? readUserFiles({
          configDir: realClaudeConfigDir(),
          chatConfigDir: chatClaudeDir(chatDirOf(this.host.metaStore, chatId)),
          cwd: options.cwd,
          memoryOff: options.memoryEnabled === false,
        })
      : { files: [], failures: [] };
    let skillCatalogue: string | undefined;
    const failures = [...reads.failures];
    if (traits.skillCatalogueAsText) {
      try {
        skillCatalogue = skillCatalogueText(discoverSkills(options.cwd));
      } catch (err) {
        failures.push({ section: 'Skill catalogue', error: (err as Error).message });
      }
    }
    return {
      provider,
      traits,
      cwd: options.cwd,
      pieces: sent,
      systemPrompt: options.systemPrompt,
      toolEdits: input.toolEdits,
      nativeRemovals: [
        ...DISALLOWED_NATIVE_TOOLS,
        ...(options.disabledTools ?? []),
        // A Patch tool whose group is switched off for agents on this host is removed too.
        ...agentDisabledToolIds(this.host.harnessConfig.agentToolGroupsOff ?? []),
      ],
      mcpServers: listing(options),
      patchMcpOff: options.patchMcpOff === true || options.mcpServer === undefined,
      skillCatalogue,
      files: reads.files,
      failures,
      mcpInstructions: mcpServerInstructions(),
      init: undefined,
      usage: undefined as ContextUsage | undefined,
    };
  }

  private publish(run: TurnRun, base: CaptureInputs, init: ParsedInit | undefined): void {
    const built = buildManifest(
      { ...base, init, mcpInstructions: mcpServerInstructions() },
      (text) => this.store.put(text),
      this.host.now(),
    );
    this.emitIfChanged(run, built);
  }

  /** The capture itself failed: say so in the record, once. */
  private failed(run: TurnRun, provider: ProviderId, err: unknown): void {
    const error = err instanceof Error ? err.message : String(err);
    this.host.logger.error({ chatId: run.chatId, err: error }, 'context capture failed');
    const manifest: ContextManifest = {
      provider,
      capturedAt: this.host.now(),
      items: [],
      error,
    };
    try {
      this.emitIfChanged(run, { manifest, blobs: [] });
    } catch (emitErr) {
      this.host.logger.error(
        { chatId: run.chatId, err: (emitErr as Error).message },
        'context capture failure could not be recorded either',
      );
    }
  }

  private emitIfChanged(run: TurnRun, built: Built): boolean {
    const { chatId } = run;
    const hash = manifestHash(built.manifest);
    if (this.store.lastManifest(chatId) === hash) return false;
    run.events.emit({
      type: 'chat.context',
      chatId,
      seq: run.events.nextSeq(),
      hash,
      manifest: built.manifest,
      createdAt: this.host.now(),
    });
    this.store.recordManifest(chatId, hash, built.blobs);
    return true;
  }

  // ---------- the goal judge ----------

  /** A callback for the judge's evaluator to report what it asks; bound to the chat it judges. */
  judgeSink(chatId: string): (asked: JudgeAsked) => void {
    return (asked) => {
      this.judgeAsked(chatId, asked);
    };
  }

  /**
   * Record what the judge was asked. Returns the seq of the `chat.judge_ruling` entry it wrote,
   * or null when none was written, so the goal runner can tell its own bookkeeping apart from
   * the chat moving on.
   */
  judgeAsked(chatId: string, asked: JudgeAsked): number | null {
    const at = this.host.now();
    const throughSeq = this.host.chatLog.recordedHighWater(chatId);
    const id = `${at}-${sha256(asked.prompt).slice(0, 8)}`;
    const base = {
      id,
      at,
      model: asked.model,
      strictness: asked.strictness,
      tools: asked.tools,
      // The history file is not stored: it is rebuilt from the chat's record up to this point.
      history: asked.tools.includes('Read') ? { chatId, throughSeq } : null,
    };
    try {
      const { hash, bytes } = this.store.put(asked.prompt);
      this.store.addJudge(chatId, { ...base, promptHash: hash, promptBytes: bytes });
      return this.announceJudge(chatId, { ...base, promptHash: hash, promptBytes: bytes });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.host.logger.error({ chatId, err: error }, 'judge capture failed');
      try {
        const failed = { ...base, promptHash: null, promptBytes: 0, error };
        this.store.addJudge(chatId, failed);
        return this.announceJudge(chatId, failed);
      } catch (storeErr) {
        this.host.logger.error(
          { chatId, err: (storeErr as Error).message },
          'judge capture failure could not be recorded either',
        );
        return null;
      }
    }
  }

  /** Tell the surfaces a ruling's received context exists, so a goal row can link to it. */
  private announceJudge(chatId: string, ruling: JudgeRulingRecord): number {
    const seq = this.host.events.nextSeq(chatId);
    this.host.events.emit({
      type: 'chat.judge_ruling',
      chatId,
      seq,
      rulingId: ruling.id,
      at: ruling.at,
      model: ruling.model,
      strictness: ruling.strictness,
      ...(ruling.promptHash === null ? {} : { promptHash: ruling.promptHash }),
      promptBytes: ruling.promptBytes,
      tools: ruling.tools,
      history: ruling.history,
      ...(ruling.error === undefined ? {} : { error: ruling.error }),
      createdAt: this.host.now(),
    });
    return seq;
  }

  // ---------- serving ----------

  /** The text behind a hash the chat's manifests (or judge rulings) name, or null when this host does not hold it for the chat. */
  readText(chatId: string, hash: string): Buffer | null {
    return this.store.holds(chatId, hash) ? this.store.read(hash) : null;
  }

  /** The chat is gone. */
  forget(chatId: string): void {
    this.chats.delete(chatId);
    this.store.release(chatId);
  }
}

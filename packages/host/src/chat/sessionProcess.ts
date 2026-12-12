// Starting a chat's agent process: the gates it must clear, what it is started with, and what a message needs of it.

import { randomUUID } from 'node:crypto';
import { modelHasCapability, parseAcpModel, SPECIAL_THREAD_IDS, type HarnessId } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { harnessOfSessionId, HARNESS_TRAITS } from '../harnesses.js';
import { chatDirOf } from '../meta.js';
import { openSessionOn, type SdkRunOptions } from '../sdkBackend.js';
import { TurnFailedError } from '../providers/claude/limits.js';
import type { LedgerEntry } from '../session/ledger.js';
import type { SessionSpec } from '../session/spec.js';
import type { StartedProcess } from '../session/ChatSession.js';
import { CapabilityUnsupportedError } from './errors.js';
import type { ChatContext, ChatOpts } from './context.js';
import type { TurnCapture } from '../context/capture.js';
import { prompts } from '../promptStore.js';
import { joinAppended } from './appendedPrompt.js';
import { buildSdkOptions, type OptionsSubject, type SdkOptionsHost } from './sdkOptions.js';
import type { Preflight } from './preflight.js';

export type ProcessHost = ChatContext &
  SdkOptionsHost & {
    readonly preflight: Preflight;
    readonly sessionStoreRoot: string | undefined;
    readonly lastQuery: Map<string, { resumeSessionId: string | undefined; at: number }>;
    readonly opts: ChatOpts;
  };

/** The gates refused the start and have already said why in the chat. */
export class StartRefused extends Error {
  constructor() {
    super('the agent process was not started: a gate refused it');
    this.name = 'StartRefused';
  }
}

/** Every account the chat may use is known to be out of credit: the first message meets the limit as if the provider had said it. */
export class LimitRefused extends Error {
  constructor(readonly failure: TurnFailedError) {
    super(failure.message);
    this.name = 'LimitRefused';
  }
}

/** The branch a process serves. */
export interface ProcessBranch {
  branchId: string;
  /** The side track it writes to; absent while it is the chat's active branch. */
  track: string | undefined;
  /** What its runner's directory is named. */
  dirName: string;
}

/** What a branch's process is started with, and what a message needs of the one running. */
export function wantedSpec(
  host: ProcessHost,
  chatId: string,
  track: string | undefined,
  fork: LedgerEntry['turn']['fork'],
  liveSessionId: string | undefined,
): SessionSpec {
  const state = host.chatState.require(chatId);
  return {
    cwd: state.folder,
    accountId: state.preferredAccountId ?? '',
    disabledTools: host.disabledTools(chatId, state.disabledTools) ?? [],
    systemPrompt: [prompts.text('agent.system-prompt'), joinAppended(host.appendedPromptFor(chatId))]
      .filter((p) => p !== undefined && p !== '')
      .join('\n\n'),
    resumeSessionId:
      fork?.fromSessionId ?? host.branches.ownSessionOf(chatId, track) ?? liveSessionId,
    fork,
    settingSources: undefined,
    effort: state.effort,
    agent: parseAcpModel(state.model)?.agentId,
  };
}

/**
 * Clear the gates and start the branch's process, for a first message that may fork, or take over the
 * runner a previous host left (`survivorId`).
 */
export async function startProcess(
  host: ProcessHost,
  chatId: string,
  branch: ProcessBranch,
  first: { uuid: string; fork: LedgerEntry['turn']['fork'] },
  abort: AbortController,
  survivorId?: string,
): Promise<
  StartedProcess & {
    newSessionId: string | undefined;
    accessToken: string;
    /** What the agent was handed, for the first turn on the process to record. */
    capture: TurnCapture | undefined;
  }
> {
  const gate = await host.preflight.gateProcess(chatId, abort.signal, branch.track, survivorId);
  if (gate === false) throw new StartRefused();
  const { state, oauth, refusedAtLimit } = gate;
  if (refusedAtLimit !== undefined) throw new LimitRefused(limitFailure(refusedAtLimit));
  const harness: HarnessId = host.chatState.harnessOf(chatId);
  const { fork } = first;
  if (chatId === SPECIAL_THREAD_IDS.manager && !modelHasCapability(state.model, 'systemPrompt'))
    host.specialThread.noteNotApplied(chatId, state.model);
  if (branch.track === undefined)
    retireForeignSession(host, chatId, state, harness, fork !== undefined);
  const resumeId =
    fork?.throughNativeId === null
      ? undefined
      : (fork?.fromSessionId ?? host.branches.sessionOf(chatId, branch.track));
  const session = await readySession(host, chatId, harness, resumeId);
  // Resume is a capability: refused, never replaced with a fresh session (spec/02 § Provider adapters).
  if (resumeId !== undefined && !modelHasCapability(state.model, 'resume')) {
    throw new CapabilityUnsupportedError(chatId, 'resume');
  }
  const newSessionId = fork !== undefined || resumeId === undefined ? randomUUID() : undefined;
  let captured: TurnCapture | undefined;
  const subject: OptionsSubject = {
    chatId,
    track: branch.track,
    branchId: branch.branchId,
    dirName: branch.dirName,
    fork,
    prompt: '',
    abort,
    durableId: survivorId ?? randomUUID(),
    onToolBoundary: undefined,
    capture: (input) => {
      captured = input;
    },
  };
  const permissionMode = host.permissionMode.forTurn(chatId, state.model, oauth.accessToken);
  const opts: SdkRunOptions = await buildSdkOptions(host, subject, {
    state,
    oauth,
    session,
    resumeId,
    turnIds: newSessionId !== undefined ? { promptId: first.uuid, newSessionId } : undefined,
    permissionMode,
    harness,
  });
  host.opts.logger.info(
    { chatId, resumeSessionId: resumeId ?? null, model: state.model ?? null },
    resumeId ? 'starting agent process (resume)' : 'starting agent process (fresh session)',
  );
  if (branch.track === undefined)
    host.lastQuery.set(chatId, { resumeSessionId: state.sessionId, at: host.now() });
  const provider = await openSessionOn(host.opts.sdkBackend, opts);
  // A provider that names its sessions itself says which one it opened.
  const minted = newSessionId === undefined ? undefined : (provider.sessionId ?? newSessionId);
  return {
    provider,
    // A process continues the session it started or minted, so a message that follows it needs no new one.
    spec: {
      ...wantedSpec(host, chatId, branch.track, undefined, undefined),
      resumeSessionId: minted ?? resumeId,
    },
    live: { ...(state.model !== undefined ? { model: state.model } : {}), permissionMode },
    ...(oauth.expiresAt !== undefined ? { credentialExpiresAt: oauth.expiresAt } : {}),
    newSessionId: minted,
    capture: captured,
    accessToken: oauth.accessToken,
  };
}

function limitFailure(refusal: {
  reason: string;
  resetsAt?: number;
  kind?: 'limit' | 'out';
  rateLimitType?: string;
}): TurnFailedError {
  return new TurnFailedError(
    refusal.reason,
    refusal.kind === 'out'
      ? { kind: 'billing_error', status: 'rejected' }
      : {
          kind: 'rate_limit',
          status: 'rejected',
          ...(refusal.rateLimitType !== undefined ? { rateLimitType: refusal.rateLimitType } : {}),
          ...(refusal.resetsAt !== undefined ? { resetsAt: refusal.resetsAt } : {}),
        },
  );
}

/** Patch never carries one provider's session into another's (spec/04 § Provider switches). */
function retireForeignSession(
  host: ProcessHost,
  chatId: string,
  state: ChatState,
  harness: HarnessId,
  forked: boolean,
): void {
  const sessionHarness = harnessOfSessionId(state.sessionId);
  if (sessionHarness !== undefined && sessionHarness !== harness && !forked) {
    host.specialThread.retireSession(chatId, { why: 'it was made by another provider' });
  }
}

/** Make the chat's session ready for a process that resumes `sessionId`; the private config dir the provider keeps for the chat, if any. */
export async function readySession(
  host: ProcessHost,
  chatId: string,
  harness: HarnessId,
  sessionId: string | undefined,
): Promise<{ configDir?: string }> {
  const traits = HARNESS_TRAITS[harness];
  const chatDir = chatDirOf(host.metaStore, chatId);
  if (sessionId !== undefined) {
    await traits.prepareSession({
      chatId,
      folder: host.chatState.require(chatId).folder,
      chatDir,
      sessionId,
      sessionStoreRoot: host.sessionStoreRoot,
      logger: host.opts.logger,
    });
  }
  const configDir = traits.configDir(chatDir);
  return configDir !== undefined ? { configDir } : {};
}

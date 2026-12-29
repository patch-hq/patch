// Starting a chat's agent process: the gates it must clear, what it is started with, and what a message needs of it.

import type { RunRequest } from '../availability/index.js';
import { randomUUID } from 'node:crypto';
import { modelHasCapability, parseAcpModel, SPECIAL_THREAD_IDS, type HarnessId } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { harnessOfSessionId, HARNESS_TRAITS } from '../harnesses.js';
import { chatDirOf } from '../meta.js';
import type { SdkRunOptions } from '../sdkBackend.js';
import type { LedgerEntry } from '../session/ledger.js';
import { CONTROL_CONTRACT, type SessionSpec } from '../session/spec.js';
import type { TurnOnDisk } from '../turnDir.js';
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

/** The branch a process serves. */
export interface ProcessBranch {
  branchId: string;
  /** The side track it writes to; absent while it is the chat's active branch. */
  track: string | undefined;
  /** What its runner's directory is named. */
  dirName: string;
}

/** The process a previous host left, as its directory records it. */
export type Survivor = Pick<TurnOnDisk, 'controlContract' | 'restricted'> & { localId: string };

/** What a branch's process is started with, and what a message needs of the one running. */
export function wantedSpec(
  host: ProcessHost,
  chatId: string,
  track: string | undefined,
  fork: LedgerEntry['turn']['fork'],
  liveSessionId: string | undefined,
  restricted: boolean,
): SessionSpec {
  const state = host.chatState.require(chatId);
  return {
    cwd: state.folder,
    accountId: state.preferredAccountId ?? '',
    disabledTools: host.disabledTools(chatId) ?? [],
    systemPrompt: [
      prompts.text('agent.system-prompt'),
      joinAppended(host.appendedPromptFor(chatId)),
    ]
      .filter((p) => p !== undefined && p !== '')
      .join('\n\n'),
    resumeSessionId:
      fork?.fromSessionId ?? host.branches.ownSessionOf(chatId, track) ?? liveSessionId,
    fork,
    settingSources: host.folderTrust.settingSources(state.folder),
    effort: state.effort,
    agent: parseAcpModel(state.model)?.agentId,
    restricted: restricted || state.restricted === true,
    controlContract: CONTROL_CONTRACT,
  };
}

/**
 * Get the credential and start the branch's process, for a first message that may fork, or take over the
 * runner a previous host left (`survivor`).
 */
export async function startProcess(
  host: ProcessHost,
  req: RunRequest,
  branch: ProcessBranch,
  first: {
    uuid: string;
    fork: LedgerEntry['turn']['fork'];
    restricted: boolean;
    /** What the messages it is started for went under before. */
    pastUuids: readonly string[];
  },
  abort: AbortController,
  accountId: string | undefined,
  survivor?: Survivor,
): Promise<
  StartedProcess & {
    newSessionId: string | undefined;
    accessToken: string;
    /** What the agent was handed, for the first turn on the process to record. */
    capture: TurnCapture | undefined;
  }
> {
  const { chatId } = req;
  const { state, oauth } = await host.preflight.clearStart(req, accountId, survivor?.localId);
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
  const restricted = first.restricted || state.restricted === true;
  const session = await readySession(host, chatId, harness, resumeId, {
    dirName: branch.dirName,
    restricted,
    running: survivor !== undefined,
  });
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
    durableId: survivor?.localId ?? randomUUID(),
    capture: (input) => {
      captured = input;
    },
  };
  const permissionMode = host.permissionMode.forTurn(
    chatId,
    state.model,
    oauth.accessToken,
    branch.branchId,
    first.restricted,
  );
  const opts: SdkRunOptions = await buildSdkOptions(host, subject, {
    state,
    oauth,
    session,
    resumeId,
    leaveOut: resumeId === undefined || fork !== undefined ? [] : first.pastUuids,
    turnIds: newSessionId !== undefined ? { promptId: first.uuid, newSessionId } : undefined,
    permissionMode,
    restricted,
    harness,
  });
  host.opts.logger.info(
    { chatId, resumeSessionId: resumeId ?? null, model: state.model ?? null },
    resumeId ? 'starting agent process (resume)' : 'starting agent process (fresh session)',
  );
  if (branch.track === undefined)
    host.lastQuery.set(chatId, { resumeSessionId: state.sessionId, at: host.now() });
  const provider = await host.opts.sdkBackend.openChatSession(opts);
  // A provider that names its sessions itself says which one it opened.
  const opened = provider.sessionId ?? newSessionId;
  const minted = opened === resumeId ? undefined : opened;
  return {
    provider,
    // A process continues the session it started or minted, so a message that follows it needs no new one.
    spec: {
      ...wantedSpec(host, chatId, branch.track, undefined, undefined, first.restricted),
      resumeSessionId: minted ?? resumeId,
      controlContract: survivor?.controlContract ?? CONTROL_CONTRACT,
      // One only thought to be restricted, with no record of it, is fit for no message.
      restricted: restricted && survivor !== undefined ? survivor.restricted : restricted,
    },
    live: {
      ...(state.model !== undefined ? { model: state.model } : {}),
      // One taken over was last told its mode by the previous host, so its next message tells it again.
      ...(survivor === undefined ? { permissionMode } : {}),
    },
    ...(oauth.expiresAt !== undefined ? { credentialExpiresAt: oauth.expiresAt } : {}),
    newSessionId: minted,
    capture: captured,
    accessToken: oauth.accessToken,
  };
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

/** Make the chat's session ready for a process that resumes `sessionId`; the private config dir the provider keeps for it, if any. */
export async function readySession(
  host: ProcessHost,
  chatId: string,
  harness: HarnessId,
  sessionId: string | undefined,
  process: { dirName: string; restricted: boolean; running: boolean },
): Promise<{ configDir?: string }> {
  const traits = HARNESS_TRAITS[harness];
  const chatDir = chatDirOf(host.metaStore, chatId);
  if (sessionId !== undefined) {
    await traits.prepareSession({
      folder: host.chatState.require(chatId).folder,
      chatDir,
      sessionId,
    });
  }
  const { restrictedConfig } = traits;
  if (process.restricted && restrictedConfig !== undefined) {
    if (!process.running) await restrictedConfig.make(chatDir, process.dirName);
    return { configDir: restrictedConfig.dir(chatDir, process.dirName) };
  }
  const configDir = traits.configDir(chatDir);
  return configDir !== undefined ? { configDir } : {};
}

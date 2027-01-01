import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { type HarnessId } from '@patch/wire';
import { chatDirOf } from '../meta.js';
import { carryFromFolder } from './repoConfig.js';
import { requireRepoConfigKeptOut, restrictedPatchHome } from './restriction.js';
import type { ChatState } from '../chatState.js';
import { sdkCredential, type BedrockRun } from '../providers/claude/env.js';
import { type SdkRunOptions } from '../sdkBackend.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import type { ChatPart } from './context.js';
import type { PermissionResult } from '../permission/open.js';
import { joinAppended } from './appendedPrompt.js';
import { prompts } from '../promptStore.js';
import type { TurnCapture } from '../context/capture.js';
import type { TurnRun } from './turnRun.js';

interface PermissionAsk {
  tool: string;
  args: Record<string, unknown>;
  description?: string;
  agentWords?: true;
  fileChanges?: true;
  decisionReason?: string;
  callId: string;
}

export type SdkOptionsHost = ChatPart<
  | 'folderTrust'
  | 'permissions'
  | 'harnessConfig'
  | 'mcpServerFor'
  | 'chatTokenFor'
  | 'extraMcpServers'
  | 'disabledTools'
  | 'durableTurnFor'
  | 'appendedPromptFor'
  | 'contextCapture'
  | 'chatEvents'
  | 'intake'
  | 'goals'
  | 'metaStore'
  | 'permissionMode'
>;

export interface TurnSdkInputs {
  state: ChatState;
  oauth: { accessToken: string; accountId?: string; bedrock?: BedrockRun };
  session: { configDir?: string };
  resumeId: string | undefined;
  leaveOut: readonly string[];
  turnIds: { promptId: string; newSessionId?: string } | undefined;
  permissionMode: SdkRunOptions['permissionMode'];
  /** A restricted turn is what it starts: its token says so, for it and whatever it leaves running. */
  restricted: boolean;
  harness: HarnessId;
}

/** What the options are built for: a turn, or a chat's session process. */
export interface OptionsSubject {
  chatId: string;
  track: string | undefined;
  /** The branch the options are for: a session's process outlives which branch is active. */
  branchId: string;
  /** What the branch's own directories are named. */
  dirName: string;
  fork: TurnRun['fork'];
  prompt: string;
  abort: AbortController;
  /** The id its durable runner is kept under; absent when nothing about it is durable. */
  durableId: string | undefined;
  /** Told what the agent is about to be handed, to record it (spec/02 § Context capture). */
  capture?: ((input: TurnCapture) => void) | undefined;
}

/** Put the agent's call to the user. An approval nobody answered is explained in a message where the refusal itself cannot carry it. */
async function askPerson(
  host: SdkOptionsHost,
  subject: OptionsSubject,
  harness: HarnessId,
  ask: PermissionAsk,
): Promise<PermissionResult> {
  const { chatId } = subject;
  const branchId = subject.branchId ?? subject.track;
  const result = await host.permissions.request(
    chatId,
    ask.tool,
    ask.args,
    ask.description,
    branchId,
    ask.decisionReason,
    ask,
  );
  if (
    result.by === 'expiry' &&
    result.denyMessage !== undefined &&
    !HARNESS_TRAITS[harness].refusalSaysWhy
  ) {
    await host.intake.sendInput({
      chatId,
      message: result.denyMessage,
      localId: randomUUID(),
      origin: 'machine',
      ...(branchId !== undefined ? { branchId } : {}),
    });
  }
  return result;
}

/** What the SDK is asked to run. */
export async function buildSdkOptions(
  host: SdkOptionsHost,
  subject: OptionsSubject,
  i: TurnSdkInputs,
): Promise<SdkRunOptions> {
  const { chatId, fork } = subject;
  const { state, oauth, turnIds } = i;
  const mcpServer = host.mcpServerFor(chatId, state.model, subject.track);
  const chatToken = host.chatTokenFor(chatId, i.restricted);
  const harness = host.harnessConfig;
  // A tool edit that cannot be applied stops the turn here, naming the prompt, rather than in the tool server.
  const toolEdits = prompts.editsWithPrefix('tool.', 'tools.');
  const systemPrompt = prompts.text('agent.system-prompt');
  const appended = host.appendedPromptFor(chatId);
  const keptOut = state.restricted === true;
  if (keptOut) requireRepoConfigKeptOut(state.model);
  const settingSources = host.folderTrust.settingSources(state.folder);
  const carried = keptOut
    ? carryFromFolder(
        state.folder,
        join(chatDirOf(host.metaStore, chatId), 'repo-plugin'),
        settingSources === undefined,
      )
    : undefined;
  const above = carried?.above;
  const patchHomeOnly = restrictedPatchHome(host, chatId, i.restricted);
  const options: SdkRunOptions = {
    prompt: subject.prompt,
    cwd: state.folder,
    ...(settingSources !== undefined ? { settingSources } : {}),
    chatId,
    ...(subject.track !== undefined ? { track: subject.track } : {}),
    resumeSessionId: i.resumeId,
    ...i.session,
    // A fork resumes the parent session only up to the shared prefix and lands in a fresh one.
    ...(fork ? { fork } : {}),
    ...(i.leaveOut.length > 0 ? { leaveOut: i.leaveOut } : {}),
    ...(turnIds ? { promptId: turnIds.promptId } : {}),
    ...(turnIds?.newSessionId !== undefined ? { newSessionId: turnIds.newSessionId } : {}),
    abortController: subject.abort,
    ...sdkCredential(oauth),
    ...(mcpServer ? { mcpServer } : {}),
    ...(chatToken !== undefined ? { chatToken } : {}),
    ...(state.model !== undefined ? { model: state.model } : {}),
    ...(state.effort !== undefined ? { effort: state.effort } : {}),
    permissionMode: i.permissionMode,
    ...(patchHomeOnly !== undefined ? { patchHomeOnly } : {}),
    ...host.goals.judges.runOptions(chatId),
    disabledTools: host.disabledTools(chatId),
    ...(subject.durableId !== undefined
      ? host.durableTurnFor(chatId, i.harness, subject.durableId, i.restricted, subject.dirName)
      : {}),
    // Wired for every mode: the SDK can still escalate a safety check under `auto` or
    // `bypassPermissions`, and with nowhere to go the turn hung.
    onPermissionRequest: (ask: PermissionAsk) => askPerson(host, subject, i.harness, ask),
    onReapRefused: (message: string) => host.chatEvents.reapRefused(chatId, message),
    // The chat's queue is the chat's own turn's.
    ...(systemPrompt ? { systemPrompt } : {}),
    // The patch-tools guidance rides as an append, so it adds to whichever prompt is in force.
    ...(appended.length > 0 || above !== undefined
      ? { toolsPrompt: [joinAppended(appended), above].filter(Boolean).join('\n\n') }
      : {}),
    ...(keptOut ? { settingSources: ['user' as const] } : {}),
    ...(carried !== undefined ? { repoPlugin: carried.repoPlugin } : {}),
    ...(harness.skills !== undefined ? { skills: harness.skills } : {}),
    ...(harness.memoryEnabled !== undefined ? { memoryEnabled: harness.memoryEnabled } : {}),
    ...(i.session.configDir !== undefined && harness.memoryEnabled !== false
      ? {
          memory: {
            dir: join(i.session.configDir, 'memory', subject.dirName),
            restricted: i.restricted,
          },
        }
      : {}),
    // A judge reads the record and nothing else: no tool of the user's own servers reaches it.
    extraMcpServers: state.subagent?.judge
      ? []
      : await host.extraMcpServers(state.folder, { repo: !keptOut }),
    ...(harness.patchMcpEnabled === false ? { patchMcpOff: true } : {}),
  };
  // What the agent is about to be handed, recorded from the same pieces the string above is joined from.
  subject.capture?.({ options, pieces: appended, toolEdits });
  return options;
}

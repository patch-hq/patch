import { modelHasCapability, type HarnessId } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { sdkCredential, type BedrockRun } from '../providers/claude/env.js';
import { type SdkRunOptions } from '../sdkBackend.js';
import type { ChatPart } from './context.js';
import { joinAppended } from './appendedPrompt.js';
import { prompts } from '../promptStore.js';
import type { TurnCapture } from '../context/capture.js';
import { chatInputToSendOptions } from '../sendOptions.js';
import type { TurnRun } from './turnRun.js';

interface PermissionAsk {
  tool: string;
  args: Record<string, unknown>;
  description?: string;
  decisionReason?: string;
}

export type SdkOptionsHost = ChatPart<
  | 'permissions'
  | 'harnessConfig'
  | 'mcpServerFor'
  | 'extraMcpServers'
  | 'disabledTools'
  | 'durableTurnFor'
  | 'appendedPromptFor'
  | 'contextCapture'
  | 'chatEvents'
  | 'pump',
  'pullQueued'
>;

export interface TurnSdkInputs {
  state: ChatState;
  oauth: { accessToken: string; accountId?: string; bedrock?: BedrockRun };
  session: { configDir?: string };
  resumeId: string | undefined;
  turnIds: { promptId: string; newSessionId?: string } | undefined;
  permissionMode: SdkRunOptions['permissionMode'];
  harness: HarnessId;
}

/** At a tool boundary the turn takes in what the server's queue holds for the chat. */
function toolBoundary(host: SdkOptionsHost, run: TurnRun): () => Promise<string | undefined> {
  const { chatId } = run;
  return async () => {
    // Only a provider that takes input mid-turn is asked; otherwise the queue waits for the turn to end.
    if (!modelHasCapability(host.chatState.get(chatId)?.model, 'steer')) return undefined;
    // The server let go of each message as it answered, so one this host cannot take is refused
    // by name and the rest still go through: a throw here would lose them all without a word.
    const delivered: string[] = [];
    for (const waiting of (await host.opts.pullQueued?.(chatId)) ?? []) {
      try {
        await host.pump.sendInput({
          ...chatInputToSendOptions(waiting),
          deliver: (text) => delivered.push(text),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        host.logger.error(
          { chatId, localId: waiting.localId, err: message },
          'a message pulled from the server queue could not be taken',
        );
        run.events.emit({
          type: 'chat.error',
          chatId,
          error: { code: 'sdk_error', message: `A queued message was not delivered: ${message}` },
          seq: run.events.nextSeq(),
          rejectedLocalId: waiting.localId,
        });
      }
    }
    return delivered.length > 0 ? delivered.join('\n\n') : undefined;
  };
}

/** What the options are built for: a turn, or a chat's session process. */
export interface OptionsSubject {
  chatId: string;
  track: string | undefined;
  /** The branch the options are for, when it is not named by `track` (a session's process outlives which branch is active). */
  branchId?: string;
  /** What the durable runner's directory is named, when the chat has several. */
  dirName?: string;
  fork: TurnRun['fork'];
  prompt: string;
  abort: AbortController;
  /** The id its durable runner is kept under; absent when nothing about it is durable. */
  durableId: string | undefined;
  onToolBoundary: (() => Promise<string | undefined>) | undefined;
  /** Told what the agent is about to be handed, to record it (spec/02 § Context capture). */
  capture?: ((input: TurnCapture) => void) | undefined;
}

/** A turn as the one the options are built for. */
export function turnSubject(host: SdkOptionsHost, run: TurnRun): OptionsSubject {
  return {
    chatId: run.chatId,
    track: run.track,
    fork: run.fork,
    prompt: run.prompt,
    abort: run.abort,
    durableId: run.policy.durable ? run.localId : undefined,
    onToolBoundary: run.policy.settlesChat ? toolBoundary(host, run) : undefined,
    capture: (input) => host.contextCapture.turnStarted(run, input),
  };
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
  const harness = host.harnessConfig;
  // A tool edit that cannot be applied stops the turn here, naming the prompt, rather than in the tool server.
  const toolEdits = prompts.editsWithPrefix('tool.', 'tools.');
  const systemPrompt = prompts.text('agent.system-prompt');
  const appended = host.appendedPromptFor(chatId);
  const options: SdkRunOptions = {
    prompt: subject.prompt,
    cwd: state.folder,
    chatId,
    ...(subject.track !== undefined ? { track: subject.track } : {}),
    resumeSessionId: i.resumeId,
    ...i.session,
    // A fork resumes the parent session only up to the shared prefix and lands in a fresh one.
    ...(fork ? { fork } : {}),
    ...(turnIds ? { promptId: turnIds.promptId } : {}),
    ...(turnIds?.newSessionId !== undefined ? { newSessionId: turnIds.newSessionId } : {}),
    abortController: subject.abort,
    ...sdkCredential(oauth),
    ...(oauth.accountId ? { accountId: oauth.accountId } : {}),
    ...(mcpServer ? { mcpServer } : {}),
    ...(state.model !== undefined ? { model: state.model } : {}),
    ...(state.effort !== undefined ? { effort: state.effort } : {}),
    permissionMode: i.permissionMode,
    // Talking to the user is the parent's job, so a subagent never gets the tools that do it.
    disabledTools: host.disabledTools(chatId, state.disabledTools),
    ...(subject.durableId !== undefined
      ? host.durableTurnFor(chatId, i.harness, subject.durableId, subject.dirName)
      : {}),
    // Wired for every mode: the SDK can still escalate a safety check under `auto` or
    // `bypassPermissions`, and with nowhere to go the turn hung.
    onPermissionRequest: (ask: PermissionAsk) =>
      host.permissions.request(
        chatId,
        ask.tool,
        ask.args,
        ask.description,
        subject.branchId ?? subject.track,
        ask.decisionReason,
      ),
    onReapRefused: (message: string) => host.chatEvents.reapRefused(chatId, message),
    // The chat's queue is the chat's own turn's.
    ...(subject.onToolBoundary ? { onToolBoundary: subject.onToolBoundary } : {}),
    ...(systemPrompt ? { systemPrompt } : {}),
    // The patch-tools guidance rides as an append, so it adds to whichever prompt is in force.
    ...(appended.length > 0 ? { toolsPrompt: joinAppended(appended) } : {}),
    ...(harness.skills !== undefined ? { skills: harness.skills } : {}),
    ...(harness.memoryEnabled !== undefined ? { memoryEnabled: harness.memoryEnabled } : {}),
    extraMcpServers: await host.extraMcpServers(state.folder),
    ...(harness.patchMcpEnabled === false ? { patchMcpOff: true } : {}),
  };
  // What the agent is about to be handed, recorded from the same pieces the string above is joined from.
  subject.capture?.({ options, pieces: appended, toolEdits });
  return options;
}

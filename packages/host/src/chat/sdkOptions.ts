import { modelHasCapability, type ChatInputEvent, type HarnessId } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import { sdkCredential, type BedrockRun, type SdkRunOptions } from '../sdkBackend.js';
import type { ChatHostCore } from './hostCore.js';
import type { PermissionResult } from './permissions.js';
import type { TurnRun } from './turnRun.js';

interface PermissionAsk {
  tool: string;
  args: Record<string, unknown>;
  description?: string;
  decisionReason?: string;
}

export interface SdkOptionsHost extends ChatHostCore {
  /** The patch tools server for one turn of a chat, or of one of its side branches. */
  mcpServerFor(
    chatId: string,
    model: string | undefined,
    branchId?: string,
  ): SdkRunOptions['mcpServer'];
  /** The host's harness configuration that rides on every turn. */
  harness(): Pick<SdkRunOptions, 'systemPrompt' | 'skills' | 'memoryEnabled'> & {
    patchMcpEnabled?: boolean;
  };
  /** The MCP servers this folder's turns get: the host's own and the ones the user's agent config names. */
  extraMcpServers(folder: string): Promise<NonNullable<SdkRunOptions['extraMcpServers']>>;
  disabledTools(chatId: string, chatOff: string[] | undefined): string[] | undefined;
  durableTurnFor(
    chatId: string,
    harness: HarnessId,
    localId: string | undefined,
  ): Pick<SdkRunOptions, 'durableTurn'>;
  appendedPromptFor(chatId: string): { toolsPrompt?: string };
  requestPermission(
    chatId: string,
    ask: PermissionAsk,
    branchId?: string,
  ): Promise<PermissionResult>;
  announceReapRefused(chatId: string, message: string): void;
  /** What the server's queue holds for the chat, if this host has one. */
  pullQueued(chatId: string): Promise<ChatInputEvent[]> | undefined;
  /** Take a queued message into the running turn; `deliver` receives its text. */
  takeQueued(event: ChatInputEvent, deliver: (text: string) => void): Promise<unknown>;
}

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
    for (const waiting of (await host.pullQueued(chatId)) ?? []) {
      try {
        await host.takeQueued(waiting, (text) => delivered.push(text));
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

/** What the SDK is asked to run for one turn. */
export async function buildSdkOptions(
  host: SdkOptionsHost,
  run: TurnRun,
  i: TurnSdkInputs,
): Promise<SdkRunOptions> {
  const { chatId, fork } = run;
  const { state, oauth, turnIds } = i;
  const mcpServer = host.mcpServerFor(chatId, state.model, run.track);
  const harness = host.harness();
  return {
    prompt: run.prompt,
    cwd: state.folder,
    chatId,
    resumeSessionId: i.resumeId,
    ...i.session,
    // A fork resumes the parent session only up to the shared prefix and lands in a fresh one.
    ...(fork ? { fork } : {}),
    ...(turnIds ? { promptId: turnIds.promptId } : {}),
    ...(turnIds?.newSessionId !== undefined ? { newSessionId: turnIds.newSessionId } : {}),
    abortController: run.abort,
    ...sdkCredential(oauth),
    ...(oauth.accountId ? { accountId: oauth.accountId } : {}),
    ...(mcpServer ? { mcpServer } : {}),
    ...(state.model !== undefined ? { model: state.model } : {}),
    ...(state.effort !== undefined ? { effort: state.effort } : {}),
    permissionMode: i.permissionMode,
    // Talking to the user is the parent's job, so a subagent never gets the tools that do it.
    disabledTools: host.disabledTools(chatId, state.disabledTools),
    ...(run.policy.durable ? host.durableTurnFor(chatId, i.harness, run.localId) : {}),
    // Wired for every mode: the SDK can still escalate a safety check under `auto` or
    // `bypassPermissions`, and with nowhere to go the turn hung.
    onPermissionRequest: (ask: PermissionAsk) => host.requestPermission(chatId, ask, run.track),
    onReapRefused: (message: string) => host.announceReapRefused(chatId, message),
    // The chat's queue is the chat's own turn's.
    ...(run.policy.settlesChat ? { onToolBoundary: toolBoundary(host, run) } : {}),
    ...(harness.systemPrompt ? { systemPrompt: harness.systemPrompt } : {}),
    // The patch-tools guidance rides as an append, so it adds to whichever prompt is in force.
    ...host.appendedPromptFor(chatId),
    ...(harness.skills !== undefined ? { skills: harness.skills } : {}),
    ...(harness.memoryEnabled !== undefined ? { memoryEnabled: harness.memoryEnabled } : {}),
    extraMcpServers: await host.extraMcpServers(state.folder),
    ...(harness.patchMcpEnabled === false ? { patchMcpOff: true } : {}),
  };
}

import type { Logger } from 'pino';
import type { AppendedPiece } from './appendedPrompt.js';
import type { WireEvent, AutoJobSettings, HarnessId } from '@patch/wire';
import type { ChatLog, HistoryWriteError } from '../chatLog.js';
import type { AgentChanges } from '../hostFiles/agentChanges.js';
import type { ChatAttachments } from '../chatAttachments.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { ChatState, ChatStateMap } from '../chatState.js';
import type { RecoveryOwner } from './recovery.js';
import type { MetaStore } from '../meta.js';
import type { HostOptions } from '../hostOptions.js';
import type { BrowserService } from '../browserService.js';
import type { UserEdits } from '../hostFiles/userEdits.js';
import type { LiveChats } from '../liveChats.js';
import type { StopActor, TurnControl, TurnEnd } from '../turnControl.js';
import type { ExtraMcpServer } from '../providers/claude/env.js';
import type { SdkRunOptions } from '../sdkBackend.js';
import type { WakeScheduler } from '../wake.js';
import type { WatchScheduler } from '../watch.js';
import type { StrayProcesses } from '../strayProcesses.js';
import type { RunningWork } from './running.js';
import type { ChatWatches } from './watches.js';
import type { AccountRoute } from './accountRoute.js';
import type { AgentResponseHooks } from './agentResponseHooks.js';
import type { Admission } from './admission.js';
import type { BranchGraph } from './branchGraph.js';
import type { ContextCapture } from '../context/capture.js';
import type { Delegates } from './delegates.js';
import type { EnvelopeHandler } from './envelopes.js';
import type { ChatEvents, ChatEventsPort } from './events.js';
import type { SessionProbe } from '../history.js';
import type { FailureHandler } from './failure.js';
import type { GoalJudgeInput } from './goalJudgeInput.js';
import type { GoalRunner } from './goalRunner.js';
import type { HostFacts } from './hostFacts.js';
import type { ChatLifecycle } from './lifecycle.js';
import type { ParkRegistry } from './park.js';
import type { PendingWork } from './pendingWork.js';
import type { ChatPermissions } from './permissions.js';
import type { TurnRefusals } from './refusals.js';
import type { SideTurns } from './sideTurns.js';
import type { ChatSnooze } from './snooze.js';
import type { ChatSpawner } from './spawner.js';
import type { SpecialThread } from './specialThread.js';
import type { StateEventBuilder } from './stateEvent.js';
import type { Startup } from './startup.js';
import type { ChatTitles } from './titles.js';
import type { ChatTodos } from './todos.js';
import type { ChatDecisions } from './decisions.js';
import type { ToolRuns } from './toolRuns.js';
import type { Preflight } from './preflight.js';
import type { SessionTurns } from './sessionTurns.js';
import type { TurnPump } from './turnPump.js';
import type { TurnOrigins } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';
import type { VoiceBridge } from './voiceBridge.js';

/** The host's options with the ones it defaults filled in. */
export type ChatOpts = Required<
  Pick<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'providerReachable'>
> &
  Omit<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'providerReachable'>;

/**
 * Everything the chat modules share, held by the Daemon and filled in as each is built. A module
 * reads a sibling only when it is called, never in its constructor, and names what it uses with
 * `ChatPart`.
 */
export interface ChatContext {
  readonly chatState: ChatStateMap;
  readonly metaStore: MetaStore;
  readonly events: ChatEventsPort;
  readonly chatEvents: ChatEvents;
  readonly logger: Logger;
  readonly opts: ChatOpts;
  now(): number;
  emitState(chatId: string): void;

  autoJobs: AutoJobSettings;
  readonly runs: Map<string, Promise<unknown>>;

  readonly accounts: AccountRoute;
  readonly agentChanges: AgentChanges;
  readonly userEdits: UserEdits;
  readonly admission: Admission;
  readonly agentHooks: AgentResponseHooks;
  readonly attachments: ChatAttachments;
  readonly branches: BranchGraph;
  readonly browser: BrowserService;
  readonly chatLog: ChatLog;
  readonly delegates: Delegates;
  readonly envelopes: EnvelopeHandler;
  readonly contextCapture: ContextCapture;
  readonly failures: FailureHandler;
  readonly goalJudge: GoalJudgeInput;
  readonly goals: GoalRunner;
  readonly hostFacts: HostFacts;
  readonly lifecycle: ChatLifecycle;
  readonly liveChats: LiveChats;
  readonly recovery: RecoveryOwner;
  readonly parks: ParkRegistry;
  readonly pending: PendingWork;
  readonly preflight: Preflight;
  readonly pump: TurnPump;
  readonly sessionTurns: SessionTurns;
  readonly permissionMode: ChatPermissionMode;
  readonly permissions: ChatPermissions;
  readonly refusals: TurnRefusals;
  readonly sideTurns: SideTurns;
  readonly snooze: ChatSnooze;
  readonly spawner: ChatSpawner;
  readonly specialThread: SpecialThread;
  readonly startup: Startup;
  readonly stateEvent: StateEventBuilder;
  readonly titles: ChatTitles;
  readonly todos: ChatTodos;
  readonly decisions: ChatDecisions;
  readonly toolRuns: ToolRuns;
  readonly turnControl: TurnControl<TurnRun>;
  readonly turnOrigins: TurnOrigins;
  readonly voice: VoiceBridge;
  readonly wake: WakeScheduler;
  readonly watch: WatchScheduler;
  readonly watches: ChatWatches;
  readonly strays: StrayProcesses;
  readonly running: RunningWork;

  listAll(): ChatState[];
  stopChat(chatId: string, by: StopActor): Promise<void>;
  harnessConfig: NonNullable<HostOptions['harnessConfig']>;
  mcpServerFor(
    chatId: string,
    model: string | undefined,
    branchId?: string,
  ): SdkRunOptions['mcpServer'];
  extraMcpServers(folder: string): Promise<ExtraMcpServer[]>;
  disabledTools(chatId: string, chatOff: string[] | undefined): string[] | undefined;
  durableTurnFor(
    chatId: string,
    harness: HarnessId,
    localId: string | undefined,
    dirName?: string,
  ): Pick<SdkRunOptions, 'durableTurn'>;
  appendedPromptFor(chatId: string): AppendedPiece[];
  forgetRun(run: TurnRun): void;
  closeTurnInHistory(run: TurnRun, end: TurnEnd): void;
  finalisePartialReply(run: TurnRun): void;
  stampTurnSummary(run: TurnRun): void;
  readHistory(req: { chatId: string; fromSeq?: number; limit?: number; branchId?: string }): {
    events: WireEvent[];
    nextFromSeq?: number;
  };
  abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void;
  readonly sessionProbe: SessionProbe;
  reportHistoryFailure(chatId: string, err: HistoryWriteError, causeSeq: number | undefined): void;
}

export type ChatCore = Pick<
  ChatContext,
  'chatState' | 'metaStore' | 'events' | 'logger' | 'now' | 'emitState'
>;

/** A module's view of the context: the shared basics, the members it names, and the options it reads. */
export type ChatPart<
  K extends keyof ChatContext = never,
  O extends keyof ChatOpts = never,
> = ChatCore & Pick<ChatContext, K> & { readonly opts: Pick<ChatOpts, O> };

import type { Logger } from 'pino';
import type {
  WireEvent,
  AutoJobSettings,
  ChatActivity,
  HarnessId,
  ProviderCapability,
} from '@patch/wire';
import type { ChatLog, HistoryWriteError } from '../chatLog.js';
import type { ChatFiles } from '../chatFiles.js';
import type { ChatAttachments } from '../chatAttachments.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { ChatStateMap } from '../chatState.js';
import type { OwedTurns } from '../owedTurn.js';
import type { PendingTurn } from '../restartResume.js';
import type { RepeatFailureGuard } from '../repeatFailureGuard.js';
import type { SendInputOptions, SpawnChatOptions } from '../sendOptions.js';
import type { MetaStore } from '../meta.js';
import type { HostOptions } from '../hostOptions.js';
import type { BrowserService } from '../browserService.js';
import type { DocEditor } from '../docEditor.js';
import type { LiveChats } from '../liveChats.js';
import type { StopActor, TurnControl, TurnEnd } from '../turnControl.js';
import type { ExtraMcpServer, SdkRunOptions } from '../sdkBackend.js';
import type { WakeScheduler } from '../wake.js';
import type { WatchScheduler } from '../watch.js';
import type { AccountRoute } from './accountRoute.js';
import type { AgentResponseHooks } from './agentResponseHooks.js';
import type { Admission } from './admission.js';
import type { BranchGraph } from './branchGraph.js';
import type { Delegates } from './delegates.js';
import type { EnvelopeHandler } from './envelopes.js';
import type { ChatEvents, ChatEventsPort } from './events.js';
import type { SleepWatch } from '../sleepWatch.js';
import type { SessionProbe } from '../history.js';
import type { RepeatTrip } from '../repeatFailureGuard.js';
import type { FailureHandler } from './failure.js';
import type { GoalJudgeInput } from './goalJudgeInput.js';
import type { GoalRunner } from './goalRunner.js';
import type { HostFacts } from './hostFacts.js';
import type { ChatLifecycle, StateChange } from './lifecycle.js';
import type { ParkRegistry } from './park.js';
import type { PendingWork } from './pendingWork.js';
import type { ChatPermissions } from './permissions.js';
import type { TurnRefusals } from './refusals.js';
import type { SideTurns } from './sideTurns.js';
import type { ChatSnooze } from './snooze.js';
import type { SpecialThread } from './specialThread.js';
import type { StateEventBuilder } from './stateEvent.js';
import type { Startup } from './startup.js';
import type { ChatTodos } from './todos.js';
import type { ToolRuns } from './toolRuns.js';
import type { TurnOrigins, TurnRequest } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';
import type { VoiceBridge } from './voiceBridge.js';

/** The host's options with the four it defaults filled in. */
export type ChatOpts = Required<
  Pick<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>
> &
  Omit<HostOptions, 'now' | 'generateChatId' | 'discoverMcpServers' | 'secrets'>;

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
  readonly runs: ReadonlyMap<string, Promise<unknown>>;
  readonly pumping: ReadonlySet<string>;
  readonly runningTurn: Map<string, PendingTurn>;
  readonly waitingForWakeSince: ReadonlyMap<string, number>;

  readonly accounts: AccountRoute;
  readonly admission: Admission;
  readonly agentHooks: AgentResponseHooks;
  readonly attachments: ChatAttachments;
  readonly branches: BranchGraph;
  readonly browser: BrowserService;
  readonly chatLog: ChatLog;
  readonly delegates: Delegates;
  readonly docs: DocEditor;
  readonly envelopes: EnvelopeHandler;
  readonly failures: FailureHandler;
  readonly files: ChatFiles;
  readonly goalJudge: GoalJudgeInput;
  readonly goals: GoalRunner;
  readonly hostFacts: HostFacts;
  readonly lifecycle: ChatLifecycle;
  readonly liveChats: LiveChats;
  readonly owed: OwedTurns;
  readonly parks: ParkRegistry;
  readonly pending: PendingWork;
  readonly permissionMode: ChatPermissionMode;
  readonly permissions: ChatPermissions;
  readonly refusals: TurnRefusals;
  readonly repeatFailures: RepeatFailureGuard;
  readonly sideTurns: SideTurns;
  readonly snooze: ChatSnooze;
  readonly specialThread: SpecialThread;
  readonly startup: Startup;
  readonly stateEvent: StateEventBuilder;
  readonly todos: ChatTodos;
  readonly toolRuns: ToolRuns;
  readonly turnControl: TurnControl<TurnRun>;
  readonly turnOrigins: TurnOrigins;
  readonly voice: VoiceBridge;
  readonly wake: WakeScheduler;
  readonly watch: WatchScheduler;

  sendInput(req: SendInputOptions): Promise<void>;
  stopChat(chatId: string, by: StopActor): Promise<void>;
  changeChat(chatId: string, change: StateChange, o?: { touch?: boolean; emit?: boolean }): boolean;
  spawnChat(req: SpawnChatOptions): Promise<string>;
  emitSpawned(chatId: string, parentChatId?: string): void;
  persistPendingTurn(chatId: string): void;
  harnessConfig: NonNullable<HostOptions['harnessConfig']>;
  harnessOf(chatId: string): HarnessId;
  patchHome(): string;
  trackRunningBash(event: WireEvent): void;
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
  ): Pick<SdkRunOptions, 'durableTurn'>;
  appendedPromptFor(chatId: string): { toolsPrompt?: string };
  forgetRun(run: TurnRun): void;
  closeTurnInHistory(run: TurnRun, end: TurnEnd): void;
  finalisePartialReply(run: TurnRun): void;
  stampTurnSummary(run: TurnRun): void;
  readHistory(req: { chatId: string; fromSeq?: number; limit?: number; branchId?: string }): {
    events: WireEvent[];
    nextFromSeq?: number;
  };
  chatDirFor(chatId: string): string;
  holdUntilFullyAwake(chatId: string, watch: SleepWatch, signal: AbortSignal): Promise<void>;
  sayAccountSwitch(chatId: string, model: string | undefined, fromId: string, toId: string): void;
  maybeGenerateTitle(chatId: string, prompt: string): void;
  abandonTurnOnHistoryFailure(run: TurnRun, err: HistoryWriteError): void;
  stopRepeatingChat(chatId: string, loop: RepeatTrip): void;
  readonly resolveOAuth: NonNullable<HostOptions['resolveOAuth']>;
  readonly sessionProbe: SessionProbe;
  refuseUnlessCapable(chatId: string, capability: ProviderCapability): boolean;
  runQuery(req: TurnRequest): Promise<boolean>;
  reportHistoryFailure(chatId: string, err: HistoryWriteError, causeSeq: number | undefined): void;
  aggregateActivity(chatId: string): ChatActivity;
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

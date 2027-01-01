import type { Logger } from 'pino';
import type { AppendedPiece } from './appendedPrompt.js';
import type { WireEvent, AutoJobSettings, HarnessId } from '@patch/wire';
import type { ChatLog, HistoryWriteError } from '../chatLog.js';
import type { FolderTrust } from '../folderTrust.js';
import type { AgentChanges } from '../hostFiles/agentChanges.js';
import type { ChatAttachments } from '../chatAttachments.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { ChatState, ChatStateMap } from '../chatState.js';
import type { MetaStore } from '../meta.js';
import type { HostOptions } from '../hostOptions.js';
import type { BrowserService } from '../browserService.js';
import type { ScreenService } from '../screen/service.js';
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
import type { GoalRunner } from './goalRunner.js';
import type { HostFacts } from './hostFacts.js';
import type { ChatLifecycle } from './lifecycle.js';
import type { PendingWork } from './pendingWork.js';
import type { ChatPermissions } from '../permission/open.js';
import type { ChatSnooze } from './snooze.js';
import type { ChatSpawner } from './spawner.js';
import type { SpecialThread } from './specialThread.js';
import type { StateEventBuilder } from './stateEvent.js';
import type { Startup } from './startup.js';
import type { ChatTitles } from './titles.js';
import type { ChatTodos } from './todos.js';
import type { ChatDecisions } from './decisions.js';
import type { ChatPanels } from './panels.js';
import type { ToolRuns } from './toolRuns.js';
import type { Preflight } from './preflight.js';
import type { SessionTurns } from './sessionTurns.js';
import type { ChatSettings } from './settings.js';
import type { Intake } from './intake.js';
import type { Availability } from '../availability/index.js';
import type { TurnOrigins } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';
import type { VoiceBridge } from './voiceBridge.js';

/** The host's options with the ones it defaults filled in. */
type Defaulted = 'now' | 'generateChatId' | 'discoverMcpServers';
export type ChatOpts = Required<Pick<HostOptions, Defaulted>> & Omit<HostOptions, Defaulted>;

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
  readonly folderTrust: FolderTrust;
  readonly mcpIdentity: (chatId: string, server: string) => string | undefined;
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
  readonly screen: ScreenService;
  readonly chatLog: ChatLog;
  readonly delegates: Delegates;
  readonly envelopes: EnvelopeHandler;
  readonly contextCapture: ContextCapture;
  readonly goals: GoalRunner;
  readonly hostFacts: HostFacts;
  readonly lifecycle: ChatLifecycle;
  readonly liveChats: LiveChats;
  readonly pending: PendingWork;
  readonly preflight: Preflight;
  readonly intake: Intake;
  readonly availability: Availability;
  readonly sessionTurns: SessionTurns;
  readonly settings: ChatSettings;
  readonly permissionMode: ChatPermissionMode;
  readonly permissions: ChatPermissions;
  readonly snooze: ChatSnooze;
  readonly spawner: ChatSpawner;
  readonly specialThread: SpecialThread;
  readonly startup: Startup;
  readonly stateEvent: StateEventBuilder;
  readonly titles: ChatTitles;
  readonly todos: ChatTodos;
  readonly decisions: ChatDecisions;
  readonly panels: ChatPanels;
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
  peekChat(chatId: string): ChatState | undefined;
  allChatIds(): string[];
  stopChat(chatId: string, by: StopActor, message?: string): Promise<void>;
  harnessConfig: NonNullable<HostOptions['harnessConfig']>;
  mcpServerFor(
    chatId: string,
    model: string | undefined,
    branchId?: string,
  ): SdkRunOptions['mcpServer'];
  chatTokenFor(chatId: string, restricted: boolean): string | undefined;
  extraMcpServers(folder: string, from?: { repo: boolean }): Promise<ExtraMcpServer[]>;
  disabledTools(chatId: string): string[] | undefined;
  durableTurnFor(
    chatId: string,
    harness: HarnessId,
    localId: string | undefined,
    restricted: boolean,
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

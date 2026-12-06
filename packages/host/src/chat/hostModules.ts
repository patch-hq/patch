import type { ChatLog } from '../chatLog.js';
import type { ChatFiles } from '../chatFiles.js';
import type { ChatAttachments } from '../chatAttachments.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { OwedTurns } from '../owedTurn.js';
import type { RepeatFailureGuard } from '../repeatFailureGuard.js';
import type { TurnControl } from '../turnControl.js';
import type { AccountRoute } from './accountRoute.js';
import type { BranchGraph } from './branchGraph.js';
import type { Delegates } from './delegates.js';
import type { FailureHandler } from './failure.js';
import type { GoalJudgeInput } from './goalJudgeInput.js';
import type { GoalRunner } from './goalRunner.js';
import type { HostFacts } from './hostFacts.js';
import type { ChatLifecycle } from './lifecycle.js';
import type { ParkRegistry } from './park.js';
import type { ChatPermissions } from './permissions.js';
import type { TurnRefusals } from './refusals.js';
import type { ChatSnooze } from './snooze.js';
import type { SpecialThread } from './specialThread.js';
import type { ChatTodos } from './todos.js';
import type { TurnOrigins } from './turnRequest.js';
import type { TurnRun } from './turnRun.js';

/** The chat modules a turn passes through; a module's host names the ones it uses with `Pick`. */
export interface ChatModules {
  readonly accounts: AccountRoute;
  readonly attachments: ChatAttachments;
  readonly branches: BranchGraph;
  readonly chatLog: ChatLog;
  readonly delegates: Delegates;
  readonly failures: FailureHandler;
  readonly files: ChatFiles;
  readonly goalJudge: GoalJudgeInput;
  readonly goals: GoalRunner;
  readonly hostFacts: HostFacts;
  readonly lifecycle: ChatLifecycle;
  readonly owed: OwedTurns;
  readonly parks: ParkRegistry;
  readonly permissionMode: ChatPermissionMode;
  readonly permissions: ChatPermissions;
  readonly refusals: TurnRefusals;
  readonly repeatFailures: RepeatFailureGuard;
  readonly snooze: ChatSnooze;
  readonly specialThread: SpecialThread;
  readonly todos: ChatTodos;
  readonly turnControl: TurnControl<TurnRun>;
  readonly turnOrigins: TurnOrigins;
}

import type { Replays } from './caller.js';
import type { RateLimiter } from '../rate-limit.js';
import type { ApprovalGate } from '../permission/gate.js';
import type { AccountDeps } from './account.js';
import type { ArtifactsDeps } from './artifacts.js';
import type { BackgroundDeps } from './background.js';
import type { BrowserDeps } from './browser.js';
import type { ChatTokenFor } from './caller.js';
import type { ChatsDeps } from './chats.js';
import type { CrossChatDeps } from './crossChat.js';
import type { DeviceLogDeps } from './deviceLog.js';
import type { DiagDeps } from './diag.js';
import type { MeetingNotesDeps } from './meetingNotes.js';
import type { DecisionsDeps } from './decisions.js';
import type { GoalsDeps } from './goals.js';
import type { HostSettingsDeps } from './hostSettings.js';
import type { JobsDeps } from './jobs.js';
import type { VoiceDeps } from './voice.js';
import type { WebhooksDeps } from './webhooks.js';

export interface AppDeps {
  logger?: boolean;
  /** Where routine request lines go instead of the main log. */
  accessLog?: { path: string; logger: import('pino').Logger };
  /**
   * The host caller's bearer (spec/02 § Control IPC): minted by the host on each
   * start and written to `~/.patch/local.key`, where the CLI in a person's
   * terminal reads it.
   */
  localKey: string;
  chatTokenFor: ChatTokenFor;
  /** The bearers of requests the host runs itself once they are allowed. */
  replays: Replays;
  /** Why this host is not dialling its server, when it refuses the address it has (serverAddress.ts). */
  serverRefusal?: () => string | undefined;
  /** Asks a person before an agent does something sensitive. */
  gate: Pick<ApprovalGate, 'withApproval' | 'run'>;
  /** Test hook for the rate limiter. */
  rateLimiter?: RateLimiter;
}

/** Everything the control socket serves, each topic taking only its own slice. */
export interface ControlDeps
  extends
    AppDeps,
    ChatsDeps,
    CrossChatDeps,
    JobsDeps,
    WebhooksDeps,
    BackgroundDeps,
    GoalsDeps,
    BrowserDeps,
    MeetingNotesDeps,
    DecisionsDeps,
    ArtifactsDeps,
    HostSettingsDeps,
    AccountDeps,
    VoiceDeps,
    DeviceLogDeps,
    DiagDeps {}

import type { RateLimiter } from '../rate-limit.js';
import type { AccountDeps } from './account.js';
import type { ArtifactsDeps } from './artifacts.js';
import type { BackgroundDeps } from './background.js';
import type { BrowserDeps } from './browser.js';
import type { ChatsDeps } from './chats.js';
import type { CrossChatDeps } from './crossChat.js';
import type { DiagDeps } from './diag.js';
import type { DocsDeps } from './docs.js';
import type { GoalsDeps } from './goals.js';
import type { HostSettingsDeps } from './hostSettings.js';
import type { JobsDeps } from './jobs.js';
import type { ToolLogEntry } from './kit.js';
import type { VoiceDeps } from './voice.js';

export interface AppDeps {
  logger?: boolean;
  /**
   * The bearer key gating EVERY route on this socket except `/healthz`
   * (spec/02 § Control IPC). Minted by the host on each start and written to
   * `~/.patch/local.key`; the CLI reads that file and the MCP child is handed
   * the value in its environment.
   */
  localKey: string;
  /** Test hook for the rate limiter. */
  rateLimiter?: RateLimiter;
  /** Structured logger for tool-call accounting. */
  toolLogger: (entry: ToolLogEntry) => void;
}

/** Everything the control socket serves, each topic taking only its own slice. */
export interface ControlDeps
  extends
    AppDeps,
    ChatsDeps,
    CrossChatDeps,
    JobsDeps,
    BackgroundDeps,
    GoalsDeps,
    BrowserDeps,
    DocsDeps,
    ArtifactsDeps,
    HostSettingsDeps,
    AccountDeps,
    VoiceDeps,
    DiagDeps {}

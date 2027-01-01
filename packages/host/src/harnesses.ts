// The host's harness registry (spec/02 § Agent backends).
//
// `@patch/wire`'s PROVIDERS table holds the plain facts about a provider (id,
// model prefix, permission modes). This holds the host-side behaviour that
// differs between them. It is a Record over every ProviderId, so adding a
// provider to PROVIDERS fails the build here until its traits are written —
// chatRunner never branches on a provider by name, it reads these.

import {
  CLAUDE_BACKEND_ID,
  isEndpointModel,
  providerForModel,
  providerForSessionId,
  type ChatErrorCode,
  type HarnessId,
} from '@patch/wire';
import { CodexTurnError } from './codexTranslate.js';
import { CODEX_BACKEND_ID } from './codexAccounts.js';
import { ACP_BACKEND_ID } from './acpRegistry.js';
import { AcpLimitError } from './acpBackend.js';
import {
  isClaudeCredentialRejectedMessage,
  isClaudeSessionInvalidError,
  prepareClaudeSession,
  soundsLikeLostSession,
} from './claudeAdapter.js';
import {
  chatClaudeDir,
  claudeSessionDataBytes,
  clearClaudeSessionData,
  restrictedClaudeConfig,
} from './claudeSessionStore.js';
import { agentHeldSession, createClaudeSessionProbe, type SessionProbe } from './history.js';
import { toolsPromptForCodex } from './toolsPrompt.js';

/** What a provider needs to make a chat's session ready for a turn. */
export interface SessionContext {
  folder: string;
  /** The chat's own dir (`~/.patch/chats/<chatId>`). */
  chatDir: string;
  /** The session the turn resumes, if any. */
  sessionId: string | undefined;
}

/** How a provider says, mid-turn, that it refused this host's credential. */
export interface CredentialRejection {
  matches(message: string): boolean;
  /** Why the host is reported unauthenticated, from the provider's own words. */
  reason(raw: string): string;
  /** The chat error the turn ends with. */
  code: ChatErrorCode;
  message(hostId: string): string;
}

/**
 * How a provider's chat is recorded as "what the agent received" (BUILD-PLAN § 2). The capture reads
 * these, never the provider's name.
 */
export interface ContextTraits {
  /** Its start-up message says what it loaded (Claude Code's `init`), so the record waits for that message. */
  readonly reportsInit: boolean;
  /** It loads the user's CLAUDE.md, memory and skills itself; Patch reads the same files so they can be shown. */
  readonly loadsUserFiles: boolean;
  /** Patch hands it the skill catalogue as text on every turn, because it does not scan `.claude/skills` itself. */
  readonly skillCatalogueAsText: boolean;
  /** Its own prompt and rules files, which Patch is not given. Absent when Patch can list what it loads instead. */
  readonly ownInstructions?: { id: string; label: string; source: string };
  /** The working folder is one of the few things Patch hands it, so it is listed. */
  readonly listsWorkingFolder: boolean;
  /** A piece of the appended prompt as this provider is sent it. */
  readonly sentText: (text: string) => string;
}

export interface HarnessTraits {
  /** How the chat's record of "what the agent received" is built. */
  readonly context: ContextTraits;
  /** The `backendId` this provider's credentials report under (`host.unauthenticated`). */
  readonly backendId: string;
  /** Is the parked-turn rate-limit resume sweep this provider's to run? */
  readonly rateLimitSweeps: boolean;
  /** May a failed turn be retried on another account? A provider that cannot say answers per error. */
  readonly turnRetrySafe: (err: unknown) => boolean;
  /** Make the chat's session ready for a turn that resumes it. */
  readonly prepareSession: (ctx: SessionContext) => Promise<void>;
  /** The private config dir the provider runs under for a chat, if it keeps one. */
  readonly configDir: (chatDir: string) => string | undefined;
  /** Every dir under the chat's own that is the chat's own work: its config dir, and where a restricted process keeps its own. */
  readonly ownDirs: (chatDir: string) => string[];
  /** Bytes of per-chat session data the provider keeps under the chat's dir; 0 when it keeps none there. */
  readonly sessionDataBytes: (chatDir: string) => Promise<number>;
  /** Removes that data and returns the bytes freed. Never touches the provider's settings or credentials. */
  readonly clearSessionData: (chatDir: string) => Promise<number>;
  /** The one it runs a restricted process under instead, made afresh for each. */
  readonly restrictedConfig?: typeof restrictedClaudeConfig;
  /**
   * How a host with no probe of its own (tests, mostly) tells whether a
   * session still exists, for the default provider: the host wiring passes a
   * probe that asks each provider (`index.ts`).
   */
  readonly defaultSessionProbe: (sessionStoreRoot: string | undefined) => SessionProbe;
  /** Does this error say the provider cannot resume the chat's session? */
  readonly sessionLost: (err: unknown) => boolean;
  /** The chat error a lost session ends a turn with. */
  readonly sessionLostCode: ChatErrorCode;
  /** How the provider refuses a credential mid-turn; absent when it has no such signal. */
  readonly credentialRejection?: CredentialRejection;
  /** Is a session bound to the account that made it, so an account switch needs a rebuild? */
  readonly sessionBoundToAccount: boolean;
  /** Does the host-wide out-of-credit aggregate describe this provider's accounts? */
  readonly hostCreditAggregate: boolean;
  /**
   * How a `patch_watch` command is held to this provider's sandbox (watchConfinement.ts):
   * `refused-when-on`, its settings can turn one on that the host cannot run a command in;
   * `codex`, the host runs the command in Codex's own; `none`, there is nothing to run it in.
   */
  readonly watchSandbox: 'refused-when-on' | 'codex' | 'none';
  /** Does a refused call tell the agent why? Where it cannot, the reason is sent to the chat as a message. */
  readonly refusalSaysWhy: boolean;
  /** Can a chat's session move to another host with the chat? */
  readonly sessionMovable: boolean;
  /** Does the host build this provider's account report itself, rather than a bare connected flag? */
  readonly buildsAccountReport: boolean;
  /** What a turn refused for want of a sign-in says. `reason` is the credential check's own. */
  readonly signedOutMessage: (hostId: string, reason: string) => string;
  /**
   * Where the provider's API answers. A failed turn whose provider cannot be reached there waits
   * for the connection instead of failing. Absent where the host cannot know (an agent's own
   * service, a configured endpoint): such a turn fails as it is.
   */
  readonly apiOrigin?: string;
}

export const HARNESS_TRAITS: Record<HarnessId, HarnessTraits> = {
  claude: {
    context: {
      reportsInit: true,
      loadsUserFiles: true,
      skillCatalogueAsText: false,
      listsWorkingFolder: false,
      sentText: (text) => text,
    },
    backendId: CLAUDE_BACKEND_ID,
    rateLimitSweeps: true,
    turnRetrySafe: () => true,
    prepareSession: prepareClaudeSession,
    configDir: chatClaudeDir,
    ownDirs: (chatDir) => [chatClaudeDir(chatDir), restrictedClaudeConfig.root(chatDir)],
    sessionDataBytes: claudeSessionDataBytes,
    clearSessionData: clearClaudeSessionData,
    restrictedConfig: restrictedClaudeConfig,
    defaultSessionProbe: (root) =>
      createClaudeSessionProbe(root !== undefined ? { claudeProjectsRoot: root } : {}),
    sessionLost: isClaudeSessionInvalidError,
    sessionLostCode: 'claude_session_invalid',
    credentialRejection: {
      matches: isClaudeCredentialRejectedMessage,
      reason: (raw) => `Claude rejected this host's credential: ${raw}`,
      code: 'claude_oauth_missing',
      message: (hostId) =>
        `${hostId}'s Claude sign-in is no longer valid, so this turn can't run. Sign in again from Settings → Hosts.`,
    },
    sessionBoundToAccount: true,
    hostCreditAggregate: true,
    watchSandbox: 'refused-when-on',
    refusalSaysWhy: true,
    sessionMovable: true,
    buildsAccountReport: true,
    signedOutMessage: (hostId) =>
      `${hostId} isn't signed in to Claude, so this turn can't run. Sign in from Settings → Hosts.`,
    apiOrigin: 'https://api.anthropic.com',
  },
  codex: {
    context: {
      reportsInit: false,
      loadsUserFiles: false,
      skillCatalogueAsText: true,
      ownInstructions: {
        id: 'codex.own',
        label: "Codex's own instructions and AGENTS.md",
        source: 'Codex reads these itself; Patch is not given them',
      },
      listsWorkingFolder: false,
      // Codex is sent the tools guidance with the Claude Code-only sentences removed.
      sentText: toolsPromptForCodex,
    },
    backendId: CODEX_BACKEND_ID,
    rateLimitSweeps: false,
    turnRetrySafe: (err) => err instanceof CodexTurnError && err.retrySafe,
    // Codex keeps its threads in its own store; nothing to prepare.
    prepareSession: async () => {},
    configDir: () => undefined,
    ownDirs: () => [],
    // It keeps its sessions in its own store, not under the chat's dir.
    sessionDataBytes: async () => 0,
    clearSessionData: async () => 0,
    defaultSessionProbe: () => agentHeldSession,
    sessionLost: soundsLikeLostSession,
    sessionLostCode: 'claude_session_invalid',
    sessionBoundToAccount: false,
    hostCreditAggregate: false,
    watchSandbox: 'codex',
    refusalSaysWhy: false,
    sessionMovable: false,
    buildsAccountReport: false,
    signedOutMessage: (_hostId, reason) => reason,
  },
  // An ACP agent (acpBackend.ts): its turn runs under the detached runner, its
  // session is the agent's own and stays where the agent keeps it, and its
  // credential is a provider key or the agent's own sign-in.
  acp: {
    context: {
      reportsInit: false,
      loadsUserFiles: false,
      skillCatalogueAsText: false,
      ownInstructions: {
        id: 'acp.own',
        label: "The agent's own prompt and rules files",
        source: 'The agent reads these itself; Patch is not given them',
      },
      listsWorkingFolder: true,
      sentText: (text) => text,
    },
    backendId: ACP_BACKEND_ID,
    rateLimitSweeps: false,
    // A limit refused before any tool ran can run again on the agent's next account.
    turnRetrySafe: (err) => err instanceof AcpLimitError && err.retrySafe,
    prepareSession: async () => {},
    configDir: () => undefined,
    ownDirs: () => [],
    // It keeps its sessions in its own store, not under the chat's dir.
    sessionDataBytes: async () => 0,
    clearSessionData: async () => 0,
    defaultSessionProbe: () => agentHeldSession,
    sessionLost: soundsLikeLostSession,
    sessionLostCode: 'claude_session_invalid',
    sessionBoundToAccount: false,
    hostCreditAggregate: false,
    watchSandbox: 'none',
    refusalSaysWhy: false,
    sessionMovable: false,
    buildsAccountReport: false,
    signedOutMessage: (_hostId, reason) => reason,
  },
};

/**
 * A Claude chat on a model endpoint (spec/02 § Provider adapters) runs on no
 * Claude account, so nothing account-shaped applies to it, and its status line
 * is not generated on a Claude small-job model the user did not choose.
 */
const { apiOrigin: _anthropic, ...claudeTraits } = HARNESS_TRAITS.claude;
void _anthropic;
const CLAUDE_ON_ENDPOINT: HarnessTraits = {
  ...claudeTraits,
  rateLimitSweeps: false,
  turnRetrySafe: () => false,
  sessionBoundToAccount: false,
  hostCreditAggregate: false,
};

export function harnessTraitsForModel(model: string | null | undefined): HarnessTraits {
  const harness = providerForModel(model);
  return harness === 'claude' && isEndpointModel(model)
    ? CLAUDE_ON_ENDPOINT
    : HARNESS_TRAITS[harness];
}

export { providerForModel as harnessOfModel, providerForSessionId as harnessOfSessionId };

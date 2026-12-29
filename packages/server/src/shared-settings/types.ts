import type { HostAsks } from '../host-asks.js';
import { type McpOAuthOps } from '../mcp-oauth.js';
import { refreshOpenAI, refreshClaude } from '../provider-refresh.js';
import { type Logger } from 'pino';
import {
  type PromptCatalogue,
  type SettingsChangedEvent,
  type WireEvent,
  type ProviderBackendId,
  type BedrockRegionPrefix,
} from '@patch/wire';
import { type AccountKeyStore } from '../secrets-key/index.js';
import { type FetchLike } from '../provider-key-check.js';
import { type ClaudeTokenValidation, type fetchClaudeUsage } from '@patch/auth';

/** A refusal a REST caller should see verbatim, with its HTTP status. */
export class SettingsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type BackendId = ProviderBackendId;

export interface ValidateOpenAIKey {
  (key: string): Promise<{ ok: true } | { ok: false; message: string }>;
}

/** The surface id settings frames to hosts are sent under. */
export const SETTINGS_SURFACE = 'shared-settings';

export interface SharedSettingsOptions {
  dataDir: string;
  /** Where this account's secrets key is kept, outside `dataDir`. */
  keyStore: AccountKeyStore;
  /** Send one frame to one host. */
  sendToHost: (hostId: string, event: WireEvent) => void;
  /** Asks a host something and waits for its answer (the AWS profile check). */
  hostAsks: Pick<HostAsks, 'ask'>;
  /** Hosts that are connected right now. */
  onlineHostIds: () => string[];
  /** The wire protocol an online host said in its hello. */
  hostProtocol: (hostId: string) => number | undefined;
  /** The host a chat lives on, when the server knows the chat. */
  chatHost?: (chatId: string) => string | null | undefined;
  /** Reads a Claude account's usage (tests inject one). */
  probeClaudeUsage?: typeof fetchClaudeUsage;
  /** Tell every surface. */
  broadcast: (event: SettingsChangedEvent) => void;
  /** A host's name, for labels made unique on import. */
  /** How a host is named in words (`Registry.hostLabel`). */
  hostName: (hostId: string) => string;
  /** Why a host that is not connected is not (`refuseAway`). */
  hostGone: (hostId: string) => string;
  validateClaude?: (token: string) => Promise<ClaudeTokenValidation>;
  validateOpenAIKey?: ValidateOpenAIKey;
  /** The HTTP client the provider-key checks use (tests inject one). */
  keyCheckFetch?: FetchLike;
  refreshOpenAI?: typeof refreshOpenAI;
  refreshClaude?: typeof refreshClaude;
  /** Renews an MCP server's OAuth sign-in; tests stand in for its authorization server. */
  renewMcpOAuth?: McpOAuthOps['renew'];
  logger?: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** The clock account states are derived against (tests). */
  now?: () => number;
  /** The prompts a save is checked against (tests supply a small one). Defaults to Patch's own. */
  promptCatalogue?: PromptCatalogue;
  /** How long a host has to answer an AWS profile check (tests shorten it). */
  profileCheckTimeoutMs?: number;
}

/** A new Claude on Amazon Bedrock account, as Settings sends it (spec/10 § Signing in). */
export interface BedrockAccountInput {
  label: string;
  hostId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
  monthlyCapUsd: number;
  auto?: boolean | undefined;
}

/** A change to a Bedrock account's row. */
export interface ClaudeAccountEdit {
  hostId?: string | undefined;
  awsProfile?: string | undefined;
  awsRegion?: string | undefined;
  regionPrefix?: BedrockRegionPrefix | undefined;
  monthlyCapUsd?: number | undefined;
}

/** How a Bedrock account a host reports signed out reads (spec/10 § Settings). */
export const AWS_SIGNED_OUT_MESSAGE = 'AWS sign-in expired';

import type { FastifyInstance } from 'fastify';
import type { Daemon } from './chatRunner.js';
import type { FolderRegistry } from './folders.js';
import type { SecretsStore } from './secrets.js';
import type { SdkBackend } from './sdkBackend.js';
import type { ClaudeTokenValidator } from './registration.js';

/** Test-only boot hook; `main()` is called with none in production, so every read of it is a no-op. */
export interface MainTestHooks {
  /** How the login shell is asked for its PATH, so a boot starts no real shell. */
  readShellPath?: (shell: string) => Promise<string>;
  onReady?: (handle: {
    shutdown: () => Promise<void>;
    daemon: Daemon;
    folderRegistry: FolderRegistry;
    secretsStore: SecretsStore;
    /** The control-IPC Fastify app — lets a test `app.inject(...)` directly. */
    app: FastifyInstance;
    /** The SDK backend in use (a `MockSdkBackend` under SDK_BACKEND=mock). */
    sdkBackend: SdkBackend;
  }) => void;
  /** Replaces the call that checks a submitted token, so tests never reach the real API. */
  validateClaudeToken?: ClaudeTokenValidator;
  /** Replaces running Claude Code's installer, so tests never install it. */
  installClaudeCode?: (home: string) => Promise<import('./claudeInstall.js').ClaudeInstallResult>;
  /** Shortens the wait between automatic Claude Code install retries. */
  claudeRetryDelaysMs?: number[];
  /** Where the host's log lines go instead of stdout — lets a test read what boot logged. */
  logStream?: import('pino').DestinationStream;
  /** Replaces the socket to Gemini Live, so a test can play the model without a network. */
  geminiWsCtor?: new (url: string) => import('ws').WebSocket;
  /** Replaces the network for the voice agent catalog's reads (voiceCatalog.ts). */
  voiceCatalogFetch?: import('./audio/voiceCatalog.js').CatalogFetch;
}

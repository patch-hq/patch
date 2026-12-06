import type { FastifyInstance } from 'fastify';
import type { Daemon } from './chatRunner.js';
import type { FolderRegistry } from './folders.js';
import type { SecretsStore } from './secrets.js';
import type { SdkBackend } from './sdkBackend.js';
import type { ClaudeTokenValidator } from './registration.js';

/**
 * Test-only boot hook (mirrors the `enableTestHooks` convention in
 * serverLink.ts). Never populated by the real CLI entry at the bottom of this
 * file — `main()` is called there with no arguments, so `testHooks` is always
 * `undefined` in production and every line below that reads it is a no-op.
 * Exists solely so an in-process integration test can (a) obtain the real
 * `shutdown()` closure to tear the host down cleanly instead of going
 * through the `process.exit`-calling control-IPC path, and (b) obtain the
 * live `daemon`/`folderRegistry`/`secretsStore` graph to assert against.
 */
export interface MainTestHooks {
  onReady?: (handle: {
    shutdown: () => Promise<void>;
    daemon: Daemon;
    folderRegistry: FolderRegistry;
    secretsStore: SecretsStore;
    /** The control-IPC Fastify app — lets a test `app.inject(...)` directly. */
    app: FastifyInstance;
    /**
     * The SDK backend this host is running against — under `SDK_BACKEND=mock`
     * (every test boot) this is a `MockSdkBackend`, letting a test `enqueue()`
     * a scripted envelope (e.g. a `rateLimit` report) ahead of a chat turn.
     */
    sdkBackend: SdkBackend;
  }) => void;
  /**
   * Replaces the Anthropic call that checks a submitted token (spec/10 §
   * Validating a pasted token). Present ONLY so a test can drive both outcomes
   * without a network — a test must never reach the real API with a real
   * credential. Undefined in production, where the real check runs.
   */
  validateClaudeToken?: ClaudeTokenValidator;
  /**
   * Replaces running Claude Code's installer on a host that has none (spec/02 §
   * Agent backends). Present ONLY so a test that boots a real backend never
   * downloads and installs Claude Code onto the machine running the tests.
   */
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

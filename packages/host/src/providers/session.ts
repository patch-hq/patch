// What a provider's long-lived agent process looks like to a `ChatSession`.
// One of these is one process, from its first message to its exit.

/** How a message joins the agent: with the running turn, at once, or only after it. */
export type SendMode = 'normal' | 'now' | 'afterTurn';

/** One message as the agent is given it. The uuid is the provider's own name for it, derived from the localId. */
export interface SessionMessage {
  localId: string;
  uuid: string;
  mode: SendMode;
  content: string;
  images?: { mediaType: string; data: string }[];
}

/** A provider failure the chat layer decides how to handle (a limit, a refused credential). */
export interface SessionFailure {
  error: Error;
}

/**
 * A failure that is only the agent's process having gone (killed, its machine rebooted, its runner lost), as
 * each provider words it. Nothing is wrong with the work: it is carried on by a new process, never failed.
 */
export function isProcessLost(error: Error): boolean {
  return /process terminated by signal|process exited \((SIG\w+|unknown)\)|runner exited/i.test(
    error.message,
  );
}

export type SessionEvent =
  | { type: 'busy' }
  /** The agent began working on this message. */
  | { type: 'started'; uuid: string }
  | { type: 'completed'; uuid: string }
  | { type: 'cancelled'; uuid: string }
  /** What the agent said; `toolBoundary` is the host's translation of one raw message. */
  | { type: 'output'; output: unknown }
  /** Every queued message has been worked through. */
  | { type: 'idle' }
  | { type: 'requiresAction' }
  | { type: 'failed'; failure: SessionFailure }
  /** The process is gone, however it ended. */
  | { type: 'exited'; code: number | null; signal: string | null; detail?: string };

/** What an agent takes while it is working; what it cannot take waits in the chat's ledger until the agent is idle. */
export interface Takes {
  /** A message joins the turn running now. */
  steer: boolean;
  /** A message is held by the agent until the turn running now has ended. */
  afterTurn: boolean;
}

export interface ProviderSession {
  readonly takes: Takes;
  /** The messages the runner's record shows an earlier host gave this process; empty for one started fresh. */
  readonly given: ReadonlySet<string>;
  /** The chat's id for the session, when the provider names it itself as the process opens it. */
  readonly sessionId?: string | undefined;
  /** Subscribe once, before the first `send`. */
  onEvent(handler: (event: SessionEvent) => void): void;
  send(message: SessionMessage): void;
  /** Whether the message was withdrawn before the agent started it. */
  cancel(uuid: string): Promise<boolean>;
  /** End the running turn; what is queued behind it goes on to run. */
  interrupt(): Promise<void>;
  /** Interrupt the running turn and resolve once the agent is idle. */
  stop(): Promise<void>;
  /** Apply a setting that does not need a new process. */
  settings(live: LiveSettings): Promise<void>;
  /** Bytes of agent output kept on disk for this process. */
  outputBytes(): number;
  /** The owner has handled everything said so far: a restart need not read it again. */
  markSettled(): void;
  /** End the process; `exited` follows. */
  close(): void;
}

export interface LiveSettings {
  model?: string;
  permissionMode?: string;
}

import { Variant } from 'dbus-next';

// Seams of the Linux screen driver: every outside thing (child processes, D-Bus, the clock) goes
// through one of these, so the tests can fake them and the real ones stay small.

export interface RunOptions {
  /** Kill the child and fail after this long. */
  timeoutMs?: number;
  /** Return stdout as a Buffer (binary output such as a PNG). */
  binary?: boolean;
  /** A child still running at the timeout is left alone and counts as started, not failed. */
  okOnTimeout?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Bytes written to the child's stdin. */
  stdin?: Buffer;
}

export interface RunResult {
  stdout: string;
  stdoutBytes: Buffer;
  stderr: string;
}

/** A child process failed to start (`ENOENT`: the program is not installed) or exited non-zero. */
export class RunError extends Error {
  constructor(
    readonly command: string,
    readonly code: string | number | null,
    readonly stderr: string,
  ) {
    super(
      code === 'ENOENT'
        ? `${command} is not installed`
        : `${command} failed${code === null ? '' : ` (${code})`}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
    );
    this.name = 'RunError';
  }
  get missing(): boolean {
    return this.code === 'ENOENT';
  }
}

/** Runs a program with an argument array (never a shell string). */
export type Run = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

export interface BusCall {
  destination: string;
  path: string;
  iface: string;
  member: string;
  signature?: string;
  body?: unknown[];
}

/** A D-Bus failure: the remote error name (`org.freedesktop.DBus.Error.UnknownObject`) and its text. */
export class BusError extends Error {
  constructor(
    readonly errorName: string,
    text: string,
  ) {
    super(`${errorName}${text ? `: ${text}` : ''}`);
    this.name = 'BusError';
  }
}

export interface BusSignalRule {
  iface: string;
  member: string;
  path?: string;
  sender?: string;
}

/** One connection to a message bus. Values are the library's own (variants have `signature`/`value`). */
export interface BusConn {
  /** This connection's unique name (`:1.42`). */
  readonly uniqueName: string;
  call(call: BusCall, timeoutMs?: number): Promise<unknown[]>;
  subscribe(rule: BusSignalRule, cb: (body: unknown[], path: string) => void): Promise<() => void>;
  close(): void;
}

export interface BusFactory {
  /** The user's session bus. */
  session(): Promise<BusConn>;
  /** The accessibility bus at `address` (from org.a11y.Bus.GetAddress). */
  address(address: string): Promise<BusConn>;
}

export interface LinuxDeps {
  run: Run;
  buses: BusFactory;
  /** The full path of the program a process runs; undefined when it has gone or is not this user's. */
  programOf: (pid: number) => string | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** A pause between synthetic keystrokes: 15–40 ms. */
  humanDelay: () => Promise<void>;
}

/** D-Bus variants arrive as `{ signature, value }`; plain values pass through. */
export function unwrap(v: unknown): unknown {
  if (v !== null && typeof v === 'object' && 'signature' in v && 'value' in v) {
    return unwrap((v as { value: unknown }).value);
  }
  return v;
}

/** `a{sv}` as a plain object of unwrapped values. */
export function dict(v: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v !== null && typeof v === 'object') {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = unwrap(val);
  }
  return out;
}

export function variant(signature: string, value: unknown): Variant {
  return new Variant(signature, value);
}

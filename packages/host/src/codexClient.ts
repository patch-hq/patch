import { CodexRuntime } from './codexRuntime.js';
import { inWorkSlice } from './workSlice.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import type { SessionRunner } from './providers/sessionRunner.js';
import { RUNNER_IN, RUNNER_OUT } from './turnRunner.js';

export type RpcObject = Record<string, any>;

function parseObject(line: string): RpcObject | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return typeof v === 'object' && v !== null ? (v as RpcObject) : undefined;
  } catch {
    return undefined;
  }
}

function linesOf(path: string): string[] {
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l.length > 0)
    : [];
}

/** The runner a chat's app-server goes under, and what it holds when it carries on a previous host's. */
export interface CodexRunner {
  durable: SessionRunner;
  recovered?: RecoveredCodexProcess | undefined;
}

/** What a runner directory says about the app-server process it holds. */
export interface RecoveredCodexProcess {
  threadId?: string;
  threadPath?: string;
  /** The highest request id the previous host used, so new ones start past it. */
  maxRequestId: number;
  /** Ids of app-server's own requests that a host has already answered. */
  answered: Set<number | string>;
  /** The messages app-server was sent. */
  given: Set<string>;
}

/**
 * Read what the process's host said to app-server (`in.jsonl`) and what it
 * answered (`out.jsonl`), to find the thread the process is on. A restarted
 * host is handed everything since the chat last settled and works out for
 * itself what was handled; its request ids start past the highest the
 * previous one used, so a replayed answer never meets a new waiter.
 */
export function recoverCodexProcess(dir: string): RecoveredCodexProcess {
  const methodById = new Map<number | string, string>();
  const answered = new Set<number | string>();
  const given = new Set<string>();
  let maxRequestId = 0;
  for (const line of linesOf(join(dir, RUNNER_IN))) {
    const m = parseObject(line);
    if (!m || m['id'] === undefined) continue;
    if (typeof m['method'] === 'string') {
      methodById.set(m['id'], m['method']);
      if (typeof m['id'] === 'number') maxRequestId = Math.max(maxRequestId, m['id']);
      const uuid: unknown = m['params']?.clientUserMessageId;
      if (typeof uuid === 'string') given.add(uuid);
    } else answered.add(m['id']);
  }
  const out: RecoveredCodexProcess = { maxRequestId, answered, given };
  for (const line of linesOf(join(dir, RUNNER_OUT))) {
    const m = parseObject(line);
    if (!m || typeof m['method'] === 'string') continue;
    const method = methodById.get(m['id']);
    const result = m['result'] as RpcObject | undefined;
    if (
      (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') &&
      typeof result?.thread?.id === 'string'
    ) {
      out.threadId = result.thread.id;
      if (typeof result.thread.path === 'string') out.threadPath = result.thread.path;
    }
  }
  return out;
}

/** Strip terminal colour and anything shaped like a JWT or API key. */
export function redactCodexLine(line: string): string {
  return line
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted-jwt]')
    .replace(/\b(sk|rt|sess)-[\w-]{10,}/g, '[redacted-key]')
    .trim();
}
export type CodexNotification = {
  method: string;
  params: RpcObject;
  id?: string | number;
  /** Set on a turn that runs under a durable runner: where this message ends in its output. */
  offset?: number;
};

/** One isolated Codex process. Never logs protocol payloads: login contains secrets. */
export class CodexClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private nextId = 0;
  private pending = new Map<
    number,
    {
      resolve: (v: RpcObject) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private listeners = new Set<(message: CodexNotification) => void>();
  private started: Promise<void> | undefined;
  /** Messages that arrived on a reattached process before anyone subscribed. */
  private held: CodexNotification[] | undefined;
  private durableExited = false;
  /** Settles once the runner holding app-server is gone. */
  private durableGone: Promise<void> | undefined;
  get processId(): number | undefined {
    return this.child?.pid;
  }
  get home(): string {
    return this.options.home;
  }
  get alive(): boolean {
    if (this.options.durable) return !this.durableExited;
    return !!this.child && this.child.exitCode === null && !this.child.killed;
  }
  constructor(
    private readonly options: {
      home: string;
      executable?: string;
      credentialStore?: 'keyring' | 'ephemeral' | 'existing' | 'file';
      timeoutMs?: number;
      externalAuth?: (
        /** Codex says the token it has was refused. */
        refused?: boolean,
      ) => Promise<{ accessToken: string; chatgptAccountId: string }>;
      /** An API-key account's key, handed to app-server at sign-in and written nowhere. */
      apiKey?: () => Promise<string>;
      /** `key=value` overrides app-server is started with. */
      config?: string[];
      /** Added to app-server's environment: a model endpoint's key (`modelEndpoints.ts`), the chat's token. */
      env?: Record<string, string>;
      /** Each stderr line, ANSI-stripped and with token-shaped strings redacted. */
      onStderr?: (line: string) => void;
      /**
       * Run app-server under a detached runner so the process outlives a host
       * restart (spec/02 § Chat sessions), or reattach to one that already is.
       */
      durable?: SessionRunner;
      /** What the previous host's runner holds, when `durable` carries it on. */
      recovered?: RecoveredCodexProcess;
    },
  ) {}

  start(): Promise<void> {
    if (this.started) return this.started;
    const started = this.boot().catch(async (error) => {
      // A failed boot (e.g. initialize timed out) must not leave the child
      // running or the rejection cached: tear down so a later start() retries.
      if (this.started === started) this.started = undefined;
      await this.close();
      throw error;
    });
    this.started = started;
    return started;
  }
  private async boot(): Promise<void> {
    mkdirSync(this.options.home, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CODEX_HOME: this.options.home,
      // Codex is silent on stderr by default; sign-in failures must reach daemon.log.
      RUST_LOG: process.env['RUST_LOG'] ?? 'warn,codex_login=info,codex_login::auth::manager=warn',
    };
    // The selected account must never inherit another provider's billing credentials.
    for (const name of [
      'OPENAI_API_KEY',
      'OPENAI_BASE_URL',
      'CHATGPT_ACCESS_TOKEN',
      'CODEX_API_KEY',
    ])
      delete env[name];
    Object.assign(env, this.options.env);
    const executable =
      this.options.executable ??
      process.env['PATCH_CODEX_EXECUTABLE'] ??
      (await new CodexRuntime(join(homedir(), '.patch/backends/codex')).ensure());
    const appArgs = [
      'app-server',
      '--stdio',
      ...(this.options.externalAuth || this.options.apiKey
        ? ['-c', 'cli_auth_credentials_store="ephemeral"']
        : this.options.credentialStore === 'existing'
          ? []
          : ['-c', `cli_auth_credentials_store="${this.options.credentialStore ?? 'keyring'}"`]),
      ...(this.options.config ?? []).flatMap((setting) => ['-c', setting]),
    ];
    const durable = this.options.durable;
    if (durable) {
      // The runner is itself started in the work slice, so app-server is not wrapped again.
      let settleGone = (): void => undefined;
      this.durableGone = new Promise<void>((resolve) => (settleGone = resolve));
      const handlers = {
        line: (line: string, end: number) => this.onLine(line, end),
        gone: (
          exit: { code: number | null; signal: string | null } | undefined,
          fault?: string,
        ) => {
          this.durableExited = true;
          this.reportDurableStderr(durable);
          this.fail(
            new Error(
              fault ?? `ChatGPT process exited (${exit?.signal ?? exit?.code ?? 'unknown'})`,
            ),
            fault === undefined,
          );
          settleGone();
        },
      };
      if (durable.attaching) {
        // Carry on the ids the previous host used, so a replayed answer can never meet a new waiter.
        this.nextId = this.options.recovered?.maxRequestId ?? 0;
        this.held = [];
        durable.attach(handlers);
        // The process was initialised, and signed in, by the host that started it.
        return;
      }
      durable.start({ command: executable, args: appArgs, cwd: homedir(), env }, handlers);
    } else {
      const launch = inWorkSlice(executable, appArgs);
      const child = spawn(launch.command, launch.args, {
        env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;
      // Always drain stderr so its pipe never fills; hand lines on only redacted.
      const onStderr = this.options.onStderr;
      if (onStderr)
        createInterface({ input: child.stderr }).on('line', (line) => {
          const clean = redactCodexLine(line);
          if (clean) onStderr(clean);
        });
      else child.stderr.resume();
      child.stdin.on('error', (error) => this.fail(error));
      child.on('error', (error) => this.fail(error));
      child.on('exit', (code, signal) =>
        this.fail(new Error(`ChatGPT process exited (${signal ?? code})`), true),
      );
      createInterface({ input: child.stdout }).on('line', (line) =>
        this.onLine(line, undefined, child),
      );
    }
    await this.request('initialize', {
      clientInfo: { name: 'patch', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.write({ method: 'initialized', params: {} });
    if (this.options.externalAuth) {
      await this.request('account/login/start', {
        type: 'chatgptAuthTokens',
        ...(await this.options.externalAuth()),
      });
    } else if (this.options.apiKey) {
      await this.request('account/login/start', {
        type: 'apiKey',
        apiKey: await this.options.apiKey(),
      });
    }
  }
  private reportDurableStderr(durable: SessionRunner): void {
    const onStderr = this.options.onStderr;
    if (!onStderr) return;
    for (const line of durable.stderrTail(8192).split('\n')) {
      const clean = redactCodexLine(line);
      if (clean) onStderr(clean);
    }
  }
  private onLine(line: string, offset?: number, child?: ChildProcessWithoutNullStreams): void {
    let msg: RpcObject;
    try {
      msg = JSON.parse(line);
    } catch {
      this.fail(new Error('ChatGPT returned invalid JSON'));
      if (child) this.signal(child, 'SIGTERM');
      else this.options.durable?.kill('SIGTERM');
      return;
    }
    if (typeof msg.method === 'string') {
      if (msg.method === 'account/chatgptAuthTokens/refresh' && this.options.externalAuth) {
        this.options.externalAuth(true).then(
          (tokens) => this.respond(msg.id, tokens),
          (error: Error) => this.respond(msg.id, undefined, error.message),
        );
        return;
      }
      // JSON-RPC makes `params` optional, so a notification can arrive
      // without one. CodexNotification declares it as always present and
      // every subscriber reads it straight off, so an absent `params` threw
      // out of this handler. Absent means "no parameters": `{}` is that.
      const notification = {
        ...msg,
        params: msg.params ?? {},
        ...(offset !== undefined ? { offset } : {}),
      } as CodexNotification;
      if (this.held) {
        this.held.push(notification);
        return;
      }
      for (const listener of this.listeners) listener(notification);
      if (msg.id !== undefined && this.listeners.size === 0)
        this.respond(msg.id, undefined, 'No handler for ChatGPT request');
      return;
    }
    const waiter = this.pending.get(msg.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.pending.delete(msg.id);
    if (msg.error) waiter.reject(new Error(`ChatGPT RPC ${msg.error.code}: ${msg.error.message}`));
    else waiter.resolve(msg.result ?? {});
  }
  request(
    method: string,
    params: RpcObject = {},
    timeoutMs = this.options.timeoutMs ?? 20000,
  ): Promise<RpcObject> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ChatGPT ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  subscribe(listener: (message: CodexNotification) => void): () => void {
    this.listeners.add(listener);
    // A reattached turn's replay waits for its first subscriber.
    const held = this.held;
    if (held) {
      this.held = undefined;
      for (const m of held) listener(m);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }
  respond(id: string | number, result?: RpcObject, error?: string): void {
    this.write(error ? { id, error: { code: -32601, message: error } } : { id, result });
  }
  private write(message: RpcObject): void {
    if (this.options.durable) {
      if (this.durableExited) throw new Error('Codex is not running');
      this.options.durable.write(JSON.stringify(message));
      return;
    }
    if (!this.child || this.child.exitCode !== null || this.child.stdin.destroyed)
      throw new Error('Codex is not running');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  /** `stopped`: the process ended, as against a fault in talking to it. */
  private fail(error: Error, stopped = false): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
    const failure = {
      method: 'patch/processFailed',
      params: { message: error.message, ...(stopped ? { stopped } : {}) },
    };
    // On a reattached process nobody has subscribed yet: the failure waits behind the replay.
    if (this.held) this.held.push(failure);
    for (const listener of this.listeners) listener(failure);
  }
  private signal(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // macOS answers EPERM, not ESRCH, for a process group whose only members are
      // zombies, which is what the group of a child that has already exited is.
      const gone = child.exitCode !== null || child.signalCode !== null;
      if (code !== 'ESRCH' && !(code === 'EPERM' && gone)) throw error;
    }
  }
  async close(): Promise<void> {
    const durable = this.options.durable;
    if (durable) {
      // The host going down lets the process carry on under the next one; only
      // a session that is closed ends its app-server, and it is closed once its runner is gone.
      if (durable.letGo || this.durableGone === undefined) return;
      durable.close();
      await this.durableGone;
      return;
    }
    this.fail(new Error('The ChatGPT session was closed'));
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.signal(child, 'SIGKILL');
        resolve();
      }, 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      this.signal(child, 'SIGTERM');
    });
    // The npm launcher may exit before native children acknowledge termination.
    this.signal(child, 'SIGKILL');
  }
}

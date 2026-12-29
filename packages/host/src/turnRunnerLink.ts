import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { inWorkSlice } from './workSlice.js';
import { isDetachingDurableTurns } from './liveTurns.js';
import { OutReader } from './outReader.js';
import { CONTROL_CONTRACT } from './session/spec.js';
import {
  ATTACH_RUNNER_PROTOCOL,
  CONSUMED,
  RUNNER_LOG,
  SUPPORTED_RUNNER_PROTOCOLS,
  TURN_META,
  inspectTurnDir,
  keepRunnerLog,
  retireTurn,
  runnerKey,
  turnDirFor,
  writeJsonAtomic,
  type Consumed,
  type DurableTurnRequest,
  type TurnOnDisk,
} from './turnDir.js';
import {
  RUNNER_EXIT,
  RUNNER_READY,
  RUNNER_SOCKET,
  type RunnerExit,
  type RunnerSpawnSpec,
  type RunnerStart,
} from './turnRunner.js';

/** What the owner of a link hears about the runner's output. */
export interface RunnerOutput {
  /** One line the agent wrote, with the offset just past it in `out.jsonl`. */
  line(line: string, end: number): void;
  /** Every line has been read. `exit` is what the runner recorded of the agent's exit; undefined when the runner went without recording one. */
  ended(exit: RunnerExit | undefined): void;
  /** The turn directory was removed on purpose, so there is no runner to reach. */
  retired(): void;
  /** The runner could not be reached. */
  unreachable(message: string): void;
}

export interface RunnerLaunch {
  harness?: string | undefined;
  /** What the runner needs to start the agent; travels over its stdin, never a file. */
  spec: RunnerSpawnSpec;
  /** Private files the agent reads from the runner's directory, by name. */
  files?: Record<string, string> | undefined;
  /** Called with the reason when the runner could not be started or its stdin failed. */
  onFail(message: string): void;
}

/**
 * The host's half of a chat's runner, for any provider: the runner process,
 * `turn.json`, reading its output from disk, the socket and the consumed
 * offset. `SessionRunner` is what a provider's session holds; the protocol
 * spoken over the lines is the provider's own.
 *
 * A runner directory belongs to one process, named for the chat (and branch).
 */
export class RunnerLink {
  readonly chatId: string;
  readonly dir: string;
  consumed: Consumed | null;
  private consumedDirty = false;
  private sock: Socket | undefined;
  private queue: string[] = [];
  private buf = '';
  private letGo = false;
  private over = false;
  private runnerProtocol: number | undefined;
  private drainScheduled = false;
  /** What the runner this link launched says once its socket is up; unset for a runner it attached to. */
  private readyLine: Readable | undefined;
  private readonly reader: OutReader;
  private out: RunnerOutput | undefined;

  constructor(private readonly req: DurableTurnRequest) {
    this.chatId = req.chatId;
    this.dir = turnDirFor(req.config, req.chatId, req.dirName);
    this.consumed = req.attach?.consumed ?? null;
    this.reader = new OutReader(this.dir, this.consumed?.settledOffset ?? 0);
  }

  private get key(): string {
    return runnerKey(this.req.config, this.dir);
  }

  /** How far into `out.jsonl` the host has read. */
  get readOffset(): number {
    return this.reader.offset;
  }

  get connected(): boolean {
    return this.sock !== undefined;
  }
  get detached(): boolean {
    return this.letGo;
  }

  /** The turn on disk this link carries on, checked: the runner is not gone and speaks a protocol we do. */
  attachable(what: string): TurnOnDisk {
    const disk = inspectTurnDir(this.dir);
    if (!disk || disk.state === 'lost') {
      throw new Error(`${what}: nothing to reattach to for chat ${this.chatId}`);
    }
    if (!SUPPORTED_RUNNER_PROTOCOLS.includes(disk.protocol)) {
      throw new Error(
        `${what}: chat ${this.chatId}'s runner speaks protocol ${disk.protocol}; this host speaks ${SUPPORTED_RUNNER_PROTOCOLS.join(', ')}`,
      );
    }
    this.runnerProtocol = disk.protocol;
    return disk;
  }

  /**
   * Start the runner. A process starts only once the one before it has gone,
   * so a directory still on disk is what a crash left: keep its log and clear it.
   */
  launch(launch: RunnerLaunch): ChildProcess {
    if (existsSync(this.dir)) {
      this.req.log.warn(
        { chatId: this.chatId, dir: this.dir },
        'a runner directory was left behind; clearing it',
      );
      keepRunnerLog(this.dir, 'leftover');
      retireTurn(this.dir);
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeJsonAtomic(join(this.dir, TURN_META), {
      chatId: this.chatId,
      localId: this.req.localId,
      ...(launch.harness !== undefined ? { harness: launch.harness } : {}),
      ...(this.req.accountId !== undefined ? { accountId: this.req.accountId } : {}),
      controlContract: CONTROL_CONTRACT,
      ...(this.req.restricted !== undefined ? { restricted: this.req.restricted } : {}),
      startedAt: Date.now(),
    });
    for (const [name, content] of Object.entries(launch.files ?? {}))
      writeFileSync(join(this.dir, name), content, { mode: 0o600 });
    const logFd = openSync(join(this.dir, RUNNER_LOG), 'a');
    const command = inWorkSlice(this.req.config.runner.command, [
      ...this.req.config.runner.args,
      this.dir,
    ]);
    const child = spawn(command.command, command.args, {
      cwd: this.dir,
      // Its own session: launchd/systemd stopping the host, or the host's own
      // process group going, must not reach it.
      detached: true,
      stdio: ['pipe', 'pipe', logFd],
      windowsHide: true,
    });
    closeSync(logFd);
    const stdin = child.stdin as Writable;
    stdin.on('error', (err) => launch.onFail(`turn runner stdin: ${err.message}`));
    stdin.end(JSON.stringify({ ...launch.spec, hostKey: this.key } satisfies RunnerStart));
    child.on('error', (err) => launch.onFail(`could not start the turn runner: ${err.message}`));
    child.unref();
    const ready = child.stdout as Readable & { unref(): void };
    ready.unref();
    this.readyLine = ready;
    return child;
  }

  /**
   * Follow the turn's output from the start of `out.jsonl` to its end. The
   * same read serves a runner just launched, one a previous host left running
   * and one that finished with nobody attached; the socket, when there is a
   * runner to reach, only says that more has been written.
   */
  follow(out: RunnerOutput, runnerFinished: boolean): void {
    this.out = out;
    if (runnerFinished) this.queueDrain();
    else if (this.readyLine) this.connectWhenReady(this.readyLine);
    else this.connectSocket();
  }

  /**
   * A runner it launched is reached once it says its socket is up, however long that takes. One that exits
   * first never got there: its exit is its owner's to report.
   */
  private connectWhenReady(ready: Readable): void {
    let said = '';
    ready.setEncoding('utf8');
    ready.on('data', (chunk: string) => {
      said += chunk;
    });
    ready.on('end', () => {
      if (said === `${RUNNER_READY}\n`) this.connectSocket();
    });
    ready.on('error', () => undefined);
  }

  private connectSocket(): void {
    const sock = connect(join(this.dir, RUNNER_SOCKET));
    sock.once('connect', () => {
      this.sock = sock;
      sock.setEncoding('utf8');
      sock.on('data', (chunk: string) => this.onData(chunk));
      sock.on('close', () => {
        if (this.over || this.letGo || isDetachingDurableTurns()) return;
        // Every nudge the runner sent arrives before `close`: what is left
        // on disk is the whole of it.
        this.queueDrain();
      });
      sock.on('error', () => undefined);
      // A runner from before protocol 4 passes over a frame it does not know.
      sock.write(`${JSON.stringify({ t: 'host', key: this.key })}\n`);
      // A protocol-1 runner sends frames only to a client that attached; any
      // frame it sends is read here as a nudge, like protocol 2's `more`.
      if (this.runnerProtocol === ATTACH_RUNNER_PROTOCOL)
        sock.write(`${JSON.stringify({ t: 'attach', from: this.reader.offset })}\n`);
      for (const f of this.queue) sock.write(f);
      this.queue = [];
      this.queueDrain();
    });
    sock.once('error', (err: NodeJS.ErrnoException) => {
      if (this.sock === sock || this.over) return;
      if (!this.letGo && !existsSync(this.dir)) {
        this.settle((o) => o.retired());
        return;
      }
      if (existsSync(join(this.dir, RUNNER_EXIT))) {
        this.queueDrain();
        return;
      }
      this.settle((o) => o.unreachable(`could not reach the turn runner: ${err.message}`));
    });
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    const frames = this.buf.split('\n');
    this.buf = frames.pop() ?? '';
    if (frames.length > 0) this.queueDrain();
  }

  /** One read per tick however many nudges arrived in it. */
  private queueDrain(): void {
    if (this.drainScheduled || this.over || this.letGo) return;
    this.drainScheduled = true;
    setImmediate(() => {
      this.drainScheduled = false;
      this.drain();
    });
  }

  private drain(): void {
    const out = this.out;
    if (!out || this.over || this.letGo) return;
    const { exit, more } = this.reader.read((line, end) => out.line(line, end));
    if (more) this.queueDrain();
    else if (exit !== undefined) this.settle((o) => o.ended(exit));
    else if (!this.sock || this.sock.destroyed) this.settle((o) => o.ended(undefined));
  }

  private settle(tell: (out: RunnerOutput) => void): void {
    if (this.over || !this.out) return;
    this.over = true;
    this.reader.close();
    tell(this.out);
  }

  /** Send a frame to the runner; held until the socket is up. */
  send(frame: unknown): void {
    if (this.letGo) return;
    const text = `${JSON.stringify(frame)}\n`;
    if (this.sock) this.sock.write(text);
    else this.queue.push(text);
  }

  /** Ask the runner to signal the agent's whole process group. */
  kill(signal: NodeJS.Signals): void {
    this.send({ t: 'kill', signal });
  }

  /** The host has handled the runner's output up to `offset` (and `envelopes` of the message ending there). */
  noteConsumed(offset: number, envelopes: number, persist = true): void {
    this.consumed = { ...this.consumed, offset, envelopes };
    this.consumedDirty = true;
    if (persist) this.persistConsumed();
  }

  /** The host has settled everything the agent said up to `offset`: a reattach reads on from there. */
  noteSettled(offset: number): void {
    this.consumed = { offset, envelopes: -1, settledOffset: offset };
    this.consumedDirty = true;
    this.persistConsumed();
  }

  persistConsumed(): void {
    if (!this.consumedDirty || this.consumed === null || !existsSync(this.dir)) return;
    writeJsonAtomic(join(this.dir, CONSUMED), this.consumed);
    this.consumedDirty = false;
  }

  /** Let go without ending anything: the next host reattaches. */
  detach(): void {
    this.persistConsumed();
    this.letGo = true;
    this.readyLine?.destroy();
    this.sock?.destroy();
    this.reader.close();
  }

  /** Stop following: the owner has ended the turn itself. */
  stop(): void {
    this.over = true;
    this.readyLine?.destroy();
    this.reader.close();
  }
}

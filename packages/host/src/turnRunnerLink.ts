import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { inWorkSlice } from './workSlice.js';
import { isDetachingDurableTurns } from './liveTurns.js';
import { OutReader } from './outReader.js';
import {
  ATTACH_RUNNER_PROTOCOL,
  CONSUMED,
  RUNNER_LOG,
  SUPPORTED_RUNNER_PROTOCOLS,
  TURN_META,
  inspectTurnDir,
  keepRunnerLog,
  readJson,
  retireTurn,
  turnDirFor,
  writeJsonAtomic,
  type Consumed,
  type DurableTurnRequest,
  type TurnOnDisk,
} from './turnDir.js';
import { RUNNER_EXIT, RUNNER_SOCKET, type RunnerExit } from './turnRunner.js';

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
  spec: unknown;
  /** Called with the reason when the runner could not be started or its stdin failed. */
  onFail(message: string): void;
}

/** A runner of an earlier turn of this chat is still alive: it is not ours to end. */
export class LiveRunnerLeftoverError extends Error {
  override readonly name = 'LiveRunnerLeftoverError';
  constructor(chatId: string) {
    super(`chat ${chatId} still has a live turn runner; not starting another over it`);
  }
}

/**
 * The host's half of one turn's runner, for any provider. Claude
 * (`DurableTurn`) and Codex (`DurableCodexProcess`) differ only in the protocol
 * spoken over the lines; the runner process, `turn.json`, reading its output
 * from disk, the socket, the consumed offset and who owns the directory are here.
 *
 * A turn directory belongs to one turn, named by `localId`. Directories are
 * per chat, so a newer turn of the chat reuses the one this turn made.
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
  private drainQueued = false;
  private readonly reader: OutReader;
  private out: RunnerOutput | undefined;

  constructor(private readonly req: DurableTurnRequest) {
    this.chatId = req.chatId;
    this.dir = turnDirFor(req.config, req.chatId, req.dirName);
    this.consumed = req.attach?.consumed ?? null;
    this.reader = new OutReader(this.dir, this.consumed?.settledOffset ?? 0);
  }

  /** How far into `out.jsonl` the host has read. */
  get readOffset(): number {
    return this.reader.offset;
  }

  get localId(): string {
    return this.req.localId;
  }
  get connected(): boolean {
    return this.sock !== undefined;
  }
  get detached(): boolean {
    return this.letGo;
  }

  /** Whether this turn still owns the directory (a newer turn of the chat has not taken it). */
  ownsDir(): boolean {
    const meta = readJson<{ localId?: string }>(join(this.dir, TURN_META));
    return meta === undefined || meta.localId === this.req.localId;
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
   * A turn of this chat that just ended can leave its runner alive for a moment
   * while it shuts down, and the turn that ran it can still be registered here
   * (stopped, not yet released). Wait for that runner to go before starting over
   * its directory. One that outlasts `timeoutMs` is left for `launch` to refuse.
   */
  async awaitPreviousRunnerGone(timeoutMs = 10000): Promise<void> {
    if (this.req.attach) return;
    const deadline = Date.now() + timeoutMs;
    // Any live runner, whatever turn it ran: a retry of a turn (a parked one
    // resuming) reuses its localId while the first attempt's runner shuts down.
    const staleLive = (): boolean => inspectTurnDir(this.dir)?.state === 'live';
    while (staleLive() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /**
   * Start this turn's runner. A directory still on disk whose runner is gone is
   * a turn nobody will carry on: keep its log and clear it. One whose runner
   * is alive is not ours to end.
   */
  launch(launch: RunnerLaunch): ChildProcess {
    const log = this.req.log;
    if (existsSync(this.dir)) {
      if (inspectTurnDir(this.dir)?.state === 'live')
        throw new LiveRunnerLeftoverError(this.chatId);
      log.error(
        { chatId: this.chatId, dir: this.dir },
        'durable turn: a previous turn of this chat was still on disk; clearing it',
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
      startedAt: Date.now(),
    });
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
      stdio: ['pipe', 'ignore', logFd],
      windowsHide: true,
    });
    closeSync(logFd);
    const stdin = child.stdin as Writable;
    stdin.on('error', (err) => launch.onFail(`turn runner stdin: ${err.message}`));
    stdin.end(JSON.stringify(launch.spec));
    child.on('error', (err) => launch.onFail(`could not start the turn runner: ${err.message}`));
    child.unref();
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
    else this.connectSocket();
  }

  private connectSocket(attempt = 0): void {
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
      if ((err.code === 'ENOENT' || err.code === 'ECONNREFUSED') && attempt < 400) {
        setTimeout(() => this.connectSocket(attempt + 1), 25);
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
    if (this.drainQueued || this.over || this.letGo) return;
    this.drainQueued = true;
    setImmediate(() => {
      this.drainQueued = false;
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
    this.sock?.destroy();
    this.reader.close();
  }

  /** Stop following: the owner has ended the turn itself. */
  stop(): void {
    this.over = true;
    this.reader.close();
  }

  /** End the socket politely, after a kill frame has been sent. */
  endSocket(): void {
    this.sock?.end();
  }
  get socketOpen(): boolean {
    return this.sock !== undefined && !this.sock.destroyed;
  }
  writeRaw(frame: unknown): void {
    this.sock?.write(`${JSON.stringify(frame)}\n`);
  }
}

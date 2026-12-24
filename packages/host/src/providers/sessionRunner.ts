// A chat's agent process under its detached runner (spec/02 § Chat sessions): the one wrapper every provider's
// session uses. One runner serves the process for its whole life; a host that restarts reattaches to it.
//
// The runner keeps everything the agent said in `out.jsonl` and everything said to it in `in.jsonl`. This
// class starts or reattaches, hands the owner each line with where it ends, and says when the agent is gone,
// which is only once its runner has gone too: a new process for the chat never starts over a live one.

import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  isDetachingDurableTurns,
  registerLiveTurn,
  unregisterLiveTurn,
  type LiveTurn,
} from '../liveTurns.js';
import {
  isAlive,
  keepRunnerLog,
  readJson,
  retireTurn,
  RUNNER_LOG,
  runnerLogTail,
  type DurableTurnRequest,
} from '../turnDir.js';
import { RunnerLink } from '../turnRunnerLink.js';
import {
  CLAUDE_STDERR,
  RUNNER_EXIT,
  RUNNER_INFO,
  RUNNER_OUT,
  type RunnerExit,
  type RunnerSpawnSpec,
} from '../turnRunner.js';

export interface SessionRunnerHandlers {
  /** One line the agent wrote, with where it ends in the output log; `replayed` when it was written before this host attached. */
  line(line: string, end: number, replayed: boolean): void;
  /** The agent and its runner are gone. `fault` says why when the runner failed rather than the agent ending. */
  gone(exit: RunnerExit | undefined, fault?: string): void;
}

/** How long a runner has to leave once its agent has, before it is ended outright. */
const RUNNER_LEAVES_MS = 5000;

export class SessionRunner implements LiveTurn {
  readonly chatId: string;
  readonly dir: string;
  private readonly link: RunnerLink;
  private handlers: SessionRunnerHandlers | undefined;
  private finished = false;
  private asked = false;
  private replayUntil = 0;
  private started = false;
  private done = false;
  /** The runner this host started, until it has exited. */
  private child: ChildProcess | undefined;
  private readonly goneWaiters: Array<() => void> = [];
  /** How far into the output the previous host had got: what lies before it was handled already. */
  readonly handledBefore: number;
  /** Where in the output this host starts reading: nothing before it will be said again. */
  readonly resumedFrom: number;

  constructor(
    private readonly req: DurableTurnRequest,
    private readonly name: string,
  ) {
    this.link = new RunnerLink(req);
    this.chatId = req.chatId;
    this.dir = this.link.dir;
    this.handledBefore = req.attach?.consumed?.offset ?? 0;
    this.resumedFrom = this.link.readOffset;
  }

  /** Whether this carries on a runner a previous host left. */
  get attaching(): boolean {
    return this.req.attach !== undefined;
  }

  get runnerUp(): boolean {
    return !this.finished && (this.link.connected || !this.link.detached);
  }

  /** The host is letting go of the runner rather than ending it. */
  get letGo(): boolean {
    return this.link.detached || isDetachingDurableTurns();
  }

  /** How far into the output has been read. */
  get readOffset(): number {
    return this.link.readOffset;
  }

  /** Start a runner and the agent under it. */
  start(
    spec: RunnerSpawnSpec,
    handlers: SessionRunnerHandlers,
    files?: Record<string, string>,
  ): void {
    this.handlers = handlers;
    this.started = true;
    const child = this.link.launch({
      harness: this.name,
      spec,
      files,
      onFail: (message) => this.end(undefined, message),
    });
    this.child = child;
    registerLiveTurn(this);
    child.on('exit', (code, signal) => {
      this.child = undefined;
      if (this.finished || this.link.connected || this.link.detached || isDetachingDurableTurns())
        return;
      // Ended on purpose before the host reached it: stopped, or its directory retired.
      if (this.asked || !existsSync(this.dir)) this.end(this.exitOf());
      // Gone before the host reached it, leaving no exit file: it never started the agent.
      else if (!existsSync(join(this.dir, RUNNER_EXIT)))
        this.end(
          undefined,
          `the runner exited (${code ?? signal}) without reporting ${this.name}'s exit${runnerLogTail(join(this.dir, RUNNER_LOG))}`,
        );
    });
    this.follow(false);
  }

  /** Carry on with the runner a previous host left. */
  attach(handlers: SessionRunnerHandlers): void {
    const disk = this.link.attachable(`durable ${this.name} session`);
    this.handlers = handlers;
    this.started = true;
    registerLiveTurn(this);
    this.req.log.info(
      { chatId: this.chatId, state: disk.state, consumed: this.link.consumed },
      `durable ${this.name} session: reattaching to the runner the previous host left`,
    );
    const out = join(this.dir, RUNNER_OUT);
    this.replayUntil = existsSync(out) ? statSync(out).size : 0;
    this.follow(disk.state !== 'live');
  }

  private follow(runnerFinished: boolean): void {
    this.link.follow(
      {
        line: (line, end) => this.handlers?.line(line, end, end <= this.replayUntil),
        ended: (exit) => this.end(exit),
        retired: () => this.end(undefined),
        unreachable: (message) => this.end(undefined, message),
      },
      runnerFinished,
    );
  }

  write(line: string): void {
    if (this.finished || this.link.detached)
      throw new Error(`the ${this.name} agent is not running`);
    this.link.send({ t: 'in', line });
  }

  /** Close the agent's stdin, which is how it is told there is no more to come. */
  endInput(): void {
    if (!this.finished) this.link.send({ t: 'end' });
  }

  /** Signal the agent's whole process group, via its runner. */
  kill(signal: NodeJS.Signals): void {
    if (this.finished || this.letGo) return;
    this.signal(signal);
  }

  /** The host has handled the agent's output up to `offset`. */
  noteConsumed(offset: number, persist = true): void {
    this.link.noteConsumed(offset, -1, persist);
  }

  /** Everything said so far is handled: a restarted host reads on from here. */
  noteSettled(): void {
    this.link.noteSettled(this.link.readOffset);
  }

  outputBytes(): number {
    return statSync(join(this.dir, RUNNER_OUT)).size;
  }

  /** What the runner recorded of the agent's exit, once it has exited. */
  exitOf(): RunnerExit | undefined {
    return readJson<RunnerExit>(join(this.dir, RUNNER_EXIT));
  }

  /** The last of what the agent wrote to stderr, for an error about it. */
  stderrTail(bytes = 2048): string {
    const path = join(this.dir, CLAUDE_STDERR);
    if (!existsSync(path)) return '';
    return readFileSync(path).subarray(-bytes).toString('utf8').trim();
  }

  persistConsumed(): void {
    this.link.persistConsumed();
  }

  /** Let go without ending anything: the next host reattaches. */
  detach(): void {
    this.link.detach();
    this.settleGone();
  }

  /** Resolves once the agent and its runner are gone and their directory with them (at once when none was started, or when let go of). */
  untilGone(): Promise<void> {
    if (!this.started || this.done) return Promise.resolve();
    return new Promise((resolve) => this.goneWaiters.push(resolve));
  }

  private settleGone(): void {
    this.done = true;
    for (const w of this.goneWaiters.splice(0)) w();
  }

  /** End the agent and its runner; `gone` follows. */
  close(): void {
    if (this.finished) return;
    this.asked = true;
    this.signal('SIGKILL');
  }

  private signal(signal: NodeJS.Signals): void {
    // A runner not yet reached cannot be told: it is ended itself, and takes what it started with it.
    if (this.child !== undefined && !this.link.connected) {
      this.asked = true;
      this.child.kill('SIGTERM');
    } else this.link.kill(signal);
  }

  private end(exit: RunnerExit | undefined, fault?: string): void {
    if (this.finished) return;
    this.finished = true;
    this.link.stop();
    unregisterLiveTurn(this);
    if (this.letGo) {
      this.handlers?.gone(exit, fault);
      this.settleGone();
      return;
    }
    if (!this.asked) keepRunnerLog(this.dir, fault !== undefined ? 'failed' : 'stopped');
    void this.runnerLeaves().then(() => {
      rmSync(this.dir, { recursive: true, force: true });
      this.handlers?.gone(exit, fault);
      this.settleGone();
    });
  }

  /**
   * Resolves once the runner process is gone, ending it if it will not leave. A runner this host started is
   * known by its process from the moment it is spawned, so one that never wrote `runner.json` is still waited for.
   */
  private async runnerLeaves(): Promise<void> {
    const pid = this.child?.pid ?? readJson<{ pid?: number }>(join(this.dir, RUNNER_INFO))?.pid;
    if (pid === undefined || (await this.runnerExits(pid, RUNNER_LEAVES_MS))) return;
    this.req.log.warn({ chatId: this.chatId }, `the ${this.name} runner did not exit; ending it`);
    keepRunnerLog(this.dir, 'unresponsive');
    retireTurn(this.dir, pid);
    await this.runnerExits(pid, Infinity);
  }

  /** Whether the runner has exited within `ms`. */
  private runnerExits(pid: number, ms: number): Promise<boolean> {
    const child = this.child;
    if (child !== undefined)
      return new Promise((resolve) => {
        const timer = Number.isFinite(ms) ? setTimeout(() => resolve(false), ms) : undefined;
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
    return (async () => {
      const deadline = Date.now() + ms;
      while (isAlive(pid) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 25));
      return !isAlive(pid);
    })();
  }
}

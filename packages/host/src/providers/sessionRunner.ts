// A chat's agent process under its detached runner, for agents that speak lines on stdio (spec/02 § Chat
// sessions). One runner serves the process for its whole life; a host that restarts reattaches to it.
//
// The runner keeps everything the agent said in `out.jsonl` and everything said to it in `in.jsonl`. This
// class starts or reattaches, hands the owner each line with where it ends, and says when the agent is gone.

import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  isDetachingDurableTurns,
  keepRunnerLog,
  registerLiveTurn,
  RUNNER_LOG,
  RunnerLink,
  runnerLogTail,
  unregisterLiveTurn,
  type DurableTurnRequest,
  type LiveTurn,
} from '../durableTurn.js';
import {
  CLAUDE_STDERR,
  RUNNER_EXIT,
  RUNNER_OUT,
  type RunnerExit,
  type RunnerSpawnSpec,
} from '../turnRunner.js';

export interface SessionRunnerHandlers {
  /** One line the agent wrote, with where it ends in the output log; `replayed` when it was written before this host attached. */
  line(line: string, end: number, replayed: boolean): void;
  /** The agent is gone. `fault` says why when the runner failed rather than the agent ending. */
  gone(exit: RunnerExit | undefined, fault?: string): void;
}

export class SessionRunner implements LiveTurn {
  readonly chatId: string;
  readonly dir: string;
  private readonly link: RunnerLink;
  private handlers: SessionRunnerHandlers | undefined;
  private finished = false;
  private asked = false;
  private replayUntil = 0;

  constructor(
    private readonly req: DurableTurnRequest,
    private readonly name: string,
  ) {
    this.link = new RunnerLink(req);
    this.chatId = req.chatId;
    this.dir = this.link.dir;
    this.handledBefore = req.attach?.consumed?.offset ?? 0;
  }

  get runnerUp(): boolean {
    return !this.finished && (this.link.connected || !this.link.detached);
  }

  /** How far into the output the previous host had got: what lies before it was handled already. */
  readonly handledBefore: number;

  /** Start a runner and the agent under it. */
  start(spec: RunnerSpawnSpec, handlers: SessionRunnerHandlers): void {
    this.handlers = handlers;
    const child = this.link.launch({
      harness: this.name,
      spec,
      onFail: (message) => this.end(undefined, message),
    });
    registerLiveTurn(this);
    child.on('exit', (code, signal) => {
      // A runner gone before the host reached it, leaving no exit file, never started the agent.
      if (
        !this.finished &&
        !this.link.connected &&
        !this.link.detached &&
        !isDetachingDurableTurns() &&
        !existsSync(join(this.dir, RUNNER_EXIT))
      )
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
    registerLiveTurn(this);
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

  /** The host has handled the agent's output up to `offset`. */
  noteConsumed(offset: number): void {
    this.link.noteConsumed(offset, -1);
  }

  /** Everything said so far is handled: a restarted host reads on from here. */
  noteSettled(): void {
    this.link.noteSettled(this.link.readOffset);
  }

  outputBytes(): number {
    return statSync(join(this.dir, RUNNER_OUT)).size;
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
  }

  /** End the agent and its runner; `gone` follows. */
  close(): void {
    this.asked = true;
    this.link.kill('SIGKILL');
  }

  private end(exit: RunnerExit | undefined, fault?: string): void {
    if (this.finished) return;
    this.finished = true;
    this.link.stop();
    unregisterLiveTurn(this);
    if (!this.link.detached && !isDetachingDurableTurns() && this.link.ownsDir()) {
      if (!this.asked) keepRunnerLog(this.dir, 'stopped');
      rmSync(this.dir, { recursive: true, force: true });
    }
    this.handlers?.gone(exit, fault);
  }
}

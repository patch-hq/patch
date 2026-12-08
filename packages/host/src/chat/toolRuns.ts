import { agentPidFor } from '../durableTurn.js';
import { cancelBashCall } from '../cancelCommand.js';
import type { WireEvent } from '@patch/wire';
import { isGroupableToolCall } from '@patch/wire';
import type { ChatPart } from './context.js';

/** spec/14 § Tool runs — a chat's open run of groupable calls, and its live narration state. */
interface ToolRunState {
  calls: Array<{
    callId: string;
    tool: string;
    args: unknown;
    failed?: boolean;
    outcome?: string;
  }>;
  /** A live narration is being generated for this run; at most one at a time. */
  narrating?: boolean;
  /** The run grew while `narrating`, so one more narration is owed when it lands. */
  narrationStale?: boolean;
  /** Set when the run closes, so a late live narration is dropped, not stamped over the final label. */
  closed?: boolean;
}

export type ToolRunsHost = ChatPart<'autoJobs' | 'strays', 'summarizeToolRun' | 'durableTurns'>;

/** The live stream's tool runs, each narrated while it grows and labelled when it closes. */
export class ToolRuns {
  private readonly runs = new Map<string, ToolRunState>();

  constructor(private readonly host: ToolRunsHost) {}

  /** Command text of each chat's Bash calls that have not returned, by callId. */
  private readonly runningBash = new Map<string, Map<string, string>>();

  private summarizer(): ToolRunsHost['opts']['summarizeToolRun'] {
    return this.host.autoJobs.toolRunLabels ? this.host.opts.summarizeToolRun : undefined;
  }

  /**
   * spec/14 § Tool runs — follow the live stream's tool runs. A groupable call
   * joins the open run; anything a surface would draw as its own row between
   * two calls (a message, an edit, a Monitor, a view_file, a permission card,
   * an artifact) closes it, as does the end of the turn.
   */
  track(event: WireEvent): void {
    if (!this.summarizer()) return;
    const chatId = (event as { chatId?: unknown }).chatId;
    if (typeof chatId !== 'string' || !this.host.chatState.has(chatId)) return;
    let run = this.runs.get(chatId);
    if (!run) {
      run = { calls: [] };
      this.runs.set(chatId, run);
    }
    switch (event.type) {
      case 'chat.tool_call':
        if (isGroupableToolCall(event.tool, event.args)) {
          run.calls.push({ callId: event.callId, tool: event.tool, args: event.args });
          this.narrate(chatId, run);
        } else {
          this.close(chatId);
        }
        return;
      case 'chat.tool_result': {
        // The summary describes what happened, not what was attempted, so a
        // call's outcome rides along with it.
        const call = run.calls.find((c) => c.callId === event.callId);
        if (!call) return;
        call.failed = event.isError === true;
        if (call.failed) {
          call.outcome =
            typeof event.result === 'string' ? event.result : JSON.stringify(event.result ?? '');
        }
        return;
      }
      case 'chat.message':
        this.close(chatId);
        return;
      case 'chat.permission_request':
      case 'chat.artifact':
        this.close(chatId);
        return;
      default:
        return;
    }
  }

  /**
   * While a run is open, keep a one-line AI narration of it current ("Looking
   * at the picture…") so no tool call ever shows as a bare static row. One
   * generation at a time per run; calls that arrive meanwhile are caught by a
   * single follow-up, so a long run costs a handful of queries, not one per call.
   */
  private narrate(chatId: string, run: ToolRunState): void {
    const gen = this.summarizer();
    const state = this.host.chatState.get(chatId);
    if (!gen || !state) return;
    if (run.narrating) {
      run.narrationStale = true;
      return;
    }
    run.narrating = true;
    run.narrationStale = false;
    const calls = run.calls.map(({ tool, args, failed, outcome }) => ({
      tool,
      args,
      ...(failed !== undefined ? { failed } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
    }));
    const callIds = run.calls.map((c) => c.callId);
    const settle = (result: { summary: string } | { error: string }): void => {
      run.narrating = false;
      if (run.closed || !this.host.chatState.has(chatId)) return;
      try {
        this.host.events.emit({
          type: 'chat.tool_run_summary',
          chatId,
          callIds,
          live: true,
          ...('summary' in result
            ? { summary: result.summary }
            : { summary: null, error: result.error }),
          seq: this.host.events.nextSeq(chatId),
        });
      } catch (err) {
        this.host.logger.error({ chatId, err }, 'tool run narration: could not stamp it');
      }
      if (run.narrationStale) this.narrate(chatId, run);
    };
    void gen({ chatId, folder: state.folder, calls, live: true }).then(
      (summary) => settle({ summary }),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.host.logger.warn({ chatId, callIds, err: message }, 'tool run narration failed');
        settle({ error: message });
      },
    );
  }

  /**
   * Close a chat's open tool run. Every run, even a lone call, is summarised in the background and its label (or
   * the reason there is none) stamped into the stream, keyed by its call ids.
   */
  close(chatId: string): void {
    const gen = this.summarizer();
    const run = this.runs.get(chatId);
    if (!gen || !run || run.calls.length === 0) return;
    const calls = run.calls;
    run.calls = [];
    run.closed = true;
    // Each closed run gets its own record: a late live narration holds the old one.
    this.runs.set(chatId, { calls: [] });
    const state = this.host.chatState.get(chatId);
    if (!state) return;
    const callIds = calls.map((c) => c.callId);
    const stamp = (result: { summary: string } | { error: string }): void => {
      if (!this.host.chatState.has(chatId)) return;
      try {
        this.host.events.emit({
          type: 'chat.tool_run_summary',
          chatId,
          callIds,
          ...('summary' in result
            ? { summary: result.summary }
            : { summary: null, error: result.error }),
          seq: this.host.events.nextSeq(chatId),
        });
      } catch (err) {
        this.host.logger.error({ chatId, err }, 'tool run summary: could not stamp it');
      }
    };
    void gen({
      chatId,
      folder: state.folder,
      calls: calls.map(({ tool, args, failed, outcome }) => ({
        tool,
        args,
        ...(failed !== undefined ? { failed } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
      })),
    }).then(
      (summary) => stamp({ summary }),
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.host.logger.warn({ chatId, callIds, err: message }, 'tool run summary failed');
        stamp({ error: message });
      },
    );
  }

  trackBash(event: WireEvent): void {
    if (event.type === 'chat.tool_call' && event.tool === 'Bash') {
      const command = (event.args as { command?: unknown } | null)?.command;
      if (typeof command !== 'string') return;
      let calls = this.runningBash.get(event.chatId);
      if (!calls) {
        calls = new Map();
        this.runningBash.set(event.chatId, calls);
      }
      calls.set(event.callId, command);
      // Calls cut off by a stop never return a result; keep the map small.
      if (calls.size > 20) calls.delete(calls.keys().next().value!);
    } else if (event.type === 'chat.tool_result') {
      if (this.runningBash.get(event.chatId)?.delete(event.callId))
        this.host.strays.note(event.chatId);
    }
  }

  /**
   * Cancel one running Bash call (`chat.tool_cancel_request`): SIGINT to what
   * that command started, leaving claude and the turn alone. Logged either
   * way, so "I pressed it and nothing happened" is answerable from the log.
   */
  async cancelBash(chatId: string, callId: string): Promise<void> {
    const command = this.runningBash.get(chatId)?.get(callId);
    const durable = this.host.opts.durableTurns;
    const agentPid = durable ? agentPidFor(durable, chatId) : undefined;
    if (command === undefined || agentPid === undefined) {
      this.host.logger.warn(
        { chatId, callId, knownCall: command !== undefined, agentPid },
        'tool cancel: nothing to cancel (call not running, or no agent process recorded)',
      );
      return;
    }
    try {
      const pids = await cancelBashCall(agentPid, command);
      this.host.logger.info({ chatId, callId, pids }, 'tool cancel: interrupted a Bash call');
    } catch (err) {
      this.host.logger.warn({ chatId, callId, err: (err as Error).message }, 'tool cancel: failed');
    }
  }
}

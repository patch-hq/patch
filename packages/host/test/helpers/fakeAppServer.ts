// An in-process stand-in for `codex app-server`, scripted by the test. It answers
// `turn/start`, `turn/steer` and `turn/interrupt` and sends the notifications the
// real one does, in the shapes codex-cli 0.154.0 uses (checked against the binary
// in test/codex-session.real.test.ts): the reply to `turn/start` comes first, then
// `turn/started` and the `userMessage` item carrying the message's `clientId`; a
// steered message's item comes only when the test says the turn got to it.

import type { CodexNotification } from '../../src/codexClient.js';

type Params = Record<string, any>;

export class FakeAppServer {
  readonly calls: Array<{ method: string; params: Params }> = [];
  readonly responded: Array<{ id: string | number; result?: unknown; error?: string }> = [];
  private readonly listeners = new Set<(m: CodexNotification) => void>();
  private turnN = 0;
  private itemN = 0;
  private pendingSteers: string[] = [];
  /** The turn app-server is running now. */
  turn: string | undefined;
  closed = false;
  /** Methods app-server answers with this error whatever the state. */
  refuse: Record<string, string> = {};
  /** What it answers to the methods that are not about a turn (`thread/start`, `thread/fork`, ...). */
  replies: Record<string, (params: Params) => Params> = {};
  /** Runs as app-server receives a request, before it answers: a test makes the turn end under it. */
  onRequest: ((method: string) => void) | undefined;
  /** The thread its notifications are about. */
  thread = 'th';

  subscribe(listener: (m: CodexNotification) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  respond(id: string | number, result?: unknown, error?: string): void {
    this.responded.push({
      id,
      ...(result !== undefined ? { result } : {}),
      ...(error ? { error } : {}),
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.fail('closed');
  }

  callsTo(method: string): Params[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.params);
  }

  async request(method: string, params: Params): Promise<Params> {
    this.calls.push({ method, params });
    this.onRequest?.(method);
    await Promise.resolve();
    if (this.refuse[method] !== undefined) throw new Error(this.refuse[method]);
    const reply = this.replies[method];
    if (reply !== undefined) return reply(params);
    if (method === 'hooks/list') {
      const key = '/<session-flags>/config.toml:pre_tool_use:0:0';
      return { data: [{ hooks: [{ key, enabled: true, trustStatus: 'trusted' }] }] };
    }
    if (method === 'turn/start') {
      if (this.turn !== undefined) throw new Error('ChatGPT RPC -32600: a turn is running');
      const id = `t${++this.turnN}`;
      this.turn = id;
      queueMicrotask(() => {
        this.emit('turn/started', { turn: { id, status: 'inProgress' } });
        this.userMessage(params['clientUserMessageId']);
      });
      return { turn: { id, status: 'inProgress', items: [] } };
    }
    if (method === 'turn/steer') {
      if (this.turn === undefined) throw new Error('ChatGPT RPC -32600: no active turn to steer');
      if (params['expectedTurnId'] !== this.turn)
        throw new Error(
          `ChatGPT RPC -32600: expected active turn id \`${params['expectedTurnId']}\``,
        );
      this.pendingSteers.push(params['clientUserMessageId']);
      return { turnId: this.turn };
    }
    if (method === 'turn/interrupt') {
      if (this.turn === undefined)
        throw new Error('ChatGPT RPC -32600: no active turn to interrupt');
      queueMicrotask(() => this.finish('interrupted'));
      return {};
    }
    throw new Error(`unexpected ${method}`);
  }

  // ---- what a test makes app-server say ----

  emit(method: string, params: Params, extra: Partial<CodexNotification> = {}): void {
    for (const listener of [...this.listeners])
      listener({
        method,
        params: { threadId: this.thread, ...(this.turn ? { turnId: this.turn } : {}), ...params },
        ...extra,
      });
  }

  /** app-server gets to the steered messages it was handed. */
  takeSteered(): void {
    for (const uuid of this.pendingSteers.splice(0)) this.userMessage(uuid);
  }

  userMessage(clientId: string): void {
    const item = { type: 'userMessage', id: `u${++this.itemN}`, clientId, content: [] };
    this.emit('item/started', { item });
    this.emit('item/completed', { item });
  }

  say(text: string): void {
    this.emit('item/completed', { item: { type: 'agentMessage', id: `a${++this.itemN}`, text } });
  }

  tool(): void {
    const item = {
      type: 'commandExecution',
      id: `c${++this.itemN}`,
      command: 'ls',
      aggregatedOutput: 'a',
      status: 'completed',
    };
    this.emit('item/started', { item });
    this.emit('item/completed', { item });
  }

  ask(id: number, method = 'item/commandExecution/requestApproval', extra: Params = {}): void {
    this.emit(method, { command: 'ls', ...extra }, { id });
  }

  finish(status: 'completed' | 'interrupted' | 'failed' = 'completed', error?: Params): void {
    const id = this.turn;
    this.emit('turn/completed', { turn: { id, status, ...(error ? { error } : {}) } });
    this.turn = undefined;
  }

  /** The process is gone. */
  fail(message: string, stopped = true): void {
    this.emit('patch/processFailed', { message, ...(stopped ? { stopped } : {}) });
  }
}

export const until = async (pred: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};

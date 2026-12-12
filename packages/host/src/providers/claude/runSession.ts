// A ProviderSession over a backend that only knows how to run one message at a time
// (`SdkBackend.run`): the mock, and every fake a test supplies. Messages run in the
// order they arrive, each as its own `run`, in the same session id; it is idle when none
// is left. The real backend has its own process-backed session and never comes here.

import { endAfterResult } from '../../endAfterResult.js';
import { untilAborted } from '../../untilAborted.js';
import type { SdkBackend, SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';
import type { LiveSettings, ProviderSession, SessionEvent, SessionMessage } from '../session.js';
import type { ClaudeOutput } from './ClaudeSession.js';

export function sessionOverRun(
  backend: Pick<SdkBackend, 'run'>,
  opts: SdkRunOptions,
): ProviderSession {
  let handler: (event: SessionEvent) => void = () => undefined;
  const waiting: SessionMessage[] = [];
  let running: { uuid: string; abort: AbortController } | undefined;
  let unfinished: string[] = [];
  let working = false;
  let closed = false;
  let sessionId = opts.resumeSessionId;
  let firstMessage = true;
  const idleWaiters: (() => void)[] = [];
  let live: LiveSettings = {};

  const emit = (event: SessionEvent): void => handler(event);

  async function runOne(messages: SessionMessage[]): Promise<void> {
    const [message] = messages as [SessionMessage, ...SessionMessage[]];
    const abort = new AbortController();
    running = { uuid: message.uuid, abort };
    unfinished = messages.map((m) => m.uuid);
    for (const m of messages) emit({ type: 'started', uuid: m.uuid });
    const forkedFrom = firstMessage ? opts.fork : undefined;
    firstMessage = false;
    try {
      for await (const env of untilAborted(
        endAfterResult(
          backend.run({
            ...opts,
            ...(live.model !== undefined ? { model: live.model } : {}),
            ...(live.permissionMode !== undefined
              ? { permissionMode: live.permissionMode as SdkRunOptions['permissionMode'] }
              : {}),
            prompt: messages.map((m) => m.content).join('\n\n'),
            ...(message.images !== undefined ? { images: message.images } : {}),
            ...(sessionId !== undefined ? { resumeSessionId: sessionId } : {}),
            fork: forkedFrom,
            abortController: abort,
          }) as AsyncIterable<SdkEnvelope>,
          (e) => e.type === 'result',
        ),
        abort.signal,
        (e) => e.type === 'tool_result',
      )) {
        if (env.sessionId !== undefined && env.sessionId !== '') sessionId = env.sessionId;
        emit({ type: 'output', output: { envelopes: [env] } satisfies ClaudeOutput });
      }
      for (const m of messages) emit({ type: 'completed', uuid: m.uuid });
      unfinished = [];
    } catch (error) {
      // An interrupt ends the message, as the real CLI's does; it is not the provider failing.
      if (!abort.signal.aborted) throw error;
      for (const m of messages) emit({ type: 'cancelled', uuid: m.uuid });
      unfinished = [];
    } finally {
      running = undefined;
    }
  }

  async function drain(): Promise<void> {
    if (working) return;
    working = true;
    emit({ type: 'busy' });
    try {
      // A real process answers over a pipe, never within the write that asked.
      await new Promise<void>((resolve) => setImmediate(resolve));
      // What waited while the agent was busy is read together when it next looks, as one turn.
      while (waiting.length > 0 && !closed) await runOne(waiting.splice(0));
      working = false;
      for (const w of idleWaiters.splice(0)) w();
      if (!closed) emit({ type: 'idle' });
    } catch (error) {
      emit({
        type: 'failed',
        failure: {
          error: error instanceof Error ? error : new Error(String(error)),
          startedUuids: unfinished,
        },
      });
      closed = true;
    } finally {
      working = false;
      for (const w of idleWaiters.splice(0)) w();
      if (closed) emit({ type: 'exited', code: null, signal: null });
    }
  }

  return {
    takes: { steer: true, afterTurn: true },
    onEvent(next) {
      handler = next;
    },
    send(message) {
      if (message.mode === 'now') {
        waiting.unshift(message);
        running?.abort.abort();
      } else waiting.push(message);
      void drain();
    },
    cancel(uuid) {
      const at = waiting.findIndex((m) => m.uuid === uuid);
      if (at === -1) return Promise.resolve(false);
      waiting.splice(at, 1);
      return Promise.resolve(true);
    },
    interrupt() {
      running?.abort.abort();
      return Promise.resolve();
    },
    async stop() {
      if (!working) return;
      const idle = new Promise<void>((resolve) => idleWaiters.push(resolve));
      waiting.length = 0;
      running?.abort.abort();
      await idle;
    },
    settings(changed: LiveSettings) {
      live = { ...live, ...changed };
      return Promise.resolve();
    },
    outputBytes: () => 0,
    markSettled: () => undefined,
    close() {
      closed = true;
      waiting.length = 0;
      running?.abort.abort();
      if (!working) emit({ type: 'exited', code: null, signal: null });
    },
  };
}

// A ProviderSession over a backend that only knows how to run one message at a time
// (`SdkBackend.run`): the mock, and every fake a test supplies. Messages run in the
// order they arrive, each as its own `run`, in the same session id; it is idle when none
// is left. The real backend has its own process-backed session and never comes here.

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
  let unfinished: string | undefined;
  let working = false;
  let closed = false;
  let sessionId = opts.resumeSessionId;
  let firstMessage = true;
  const idleWaiters: (() => void)[] = [];

  const emit = (event: SessionEvent): void => handler(event);

  async function runOne(message: SessionMessage): Promise<void> {
    const abort = new AbortController();
    running = { uuid: message.uuid, abort };
    unfinished = message.uuid;
    emit({ type: 'started', uuid: message.uuid });
    const forkedFrom = firstMessage ? opts.fork : undefined;
    firstMessage = false;
    try {
      for await (const env of backend.run({
        ...opts,
        prompt: message.content,
        ...(message.images !== undefined ? { images: message.images } : {}),
        ...(sessionId !== undefined ? { resumeSessionId: sessionId } : {}),
        fork: forkedFrom,
        abortController: abort,
      }) as AsyncIterable<SdkEnvelope>) {
        if (env.sessionId !== undefined && env.sessionId !== '') sessionId = env.sessionId;
        emit({ type: 'output', output: { envelopes: [env] } satisfies ClaudeOutput });
      }
      emit({ type: 'completed', uuid: message.uuid });
      unfinished = undefined;
    } finally {
      running = undefined;
    }
  }

  async function drain(): Promise<void> {
    if (working) return;
    working = true;
    emit({ type: 'busy' });
    try {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        if (closed) break;
        await runOne(next);
      }
      if (!closed) emit({ type: 'idle' });
    } catch (error) {
      emit({
        type: 'failed',
        failure: {
          error: error instanceof Error ? error : new Error(String(error)),
          startedUuids: unfinished === undefined ? [] : [unfinished],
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
    async stop() {
      if (!working) return;
      const idle = new Promise<void>((resolve) => idleWaiters.push(resolve));
      waiting.length = 0;
      running?.abort.abort();
      await idle;
    },
    settings(_live: LiveSettings) {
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

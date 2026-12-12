import type { SdkBackend } from '../../src/sdkBackend.js';
import { mockSession } from '../../src/providers/claude/mock.js';

/**
 * A test double that only knows how to answer one message (`run`), given the chat session every backend
 * has: messages run one after another, in one session id. A backend that already has sessions is left as it is.
 */
export function withSessions<B extends Pick<SdkBackend, 'run'>>(backend: B): B & SdkBackend {
  const sessions = backend as Partial<SdkBackend>;
  sessions.openChatSession ??= (opts) => Promise.resolve(mockSession(backend, opts));
  return backend as B & SdkBackend;
}

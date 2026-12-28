// `patch.spawn.response` — the named host's own outcome for a cross-host
// spawn (spec/03 § Cross-chat tools).
//
// Without this frame a cross-host `patch.spawn` was fire-and-forget: a target
// that REFUSED the spawn reported nothing, and the calling agent's tool call
// returned success for a chat that did not exist. These assertions are the
// contract that makes that impossible — the answer names the host, carries
// the request it belongs to, and says out loud whether it worked.

import { describe, it, expect } from 'vitest';
import { PatchSpawnEvent, PatchSpawnResponseEvent } from '../src/index.js';

const ok = {
  type: 'patch.spawn.response',
  requestId: 'req-1',
  sourceChatId: 'chat-src',
  hostId: 'host-b',
  folder: '/work/qa',
  ok: true,
  chatId: 'chat-new',
} as const;

describe('patch.spawn.response', () => {
  it('accepts a refusal carrying the reason the target host gave', () => {
    const res = PatchSpawnResponseEvent.safeParse({
      type: 'patch.spawn.response',
      requestId: 'req-1',
      sourceChatId: 'chat-src',
      hostId: 'host-b',
      folder: '/work/qa',
      ok: false,
      error: { code: 'no_model_catalogue', message: 'never read a model catalogue' },
    });
    expect(res.success).toBe(true);
  });

  it('requires the host that answered — an error that names no host is unactionable', () => {
    const { hostId: _drop, ...noHost } = ok;
    void _drop;
    const res = PatchSpawnResponseEvent.safeParse(noHost);
    expect(res.success).toBe(false);
    expect(res.success ? [] : res.error.issues.map((i) => i.path.join('.'))).toContain('hostId');
  });

  it('reads an error code a newer build added, keeping it — its message still says what happened', () => {
    const parsed = PatchSpawnResponseEvent.safeParse({
      ...ok,
      ok: false,
      chatId: undefined,
      error: { code: 'made_up', message: 'nope' },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.error?.code).toBe('made_up');
  });

  it('pairs with a request that carries the same requestId', () => {
    const res = PatchSpawnEvent.safeParse({
      type: 'patch.spawn',
      sourceChatId: 'chat-src',
      hostId: 'host-b',
      folder: '/work/qa',
      prompt: 'hi',
      requestId: 'req-1',
    });
    expect(res.success).toBe(true);
    // Without one there is nothing to answer.
    expect(
      PatchSpawnEvent.safeParse({
        type: 'patch.spawn',
        sourceChatId: 'chat-src',
        hostId: 'host-a',
        folder: '/work/qa',
        prompt: 'hi',
      }).success,
    ).toBe(false);
  });
});

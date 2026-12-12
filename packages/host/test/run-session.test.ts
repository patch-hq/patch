import { describe, expect, it } from 'vitest';
import { sessionOverRun } from '../src/providers/claude/runSession.js';
import type { SdkEnvelope, SdkRunOptions } from '../src/sdkBackend.js';
import type { SessionEvent, SessionMessage } from '../src/providers/session.js';

const opts = { cwd: '/tmp', abortController: new AbortController() } as unknown as SdkRunOptions;
/** A real process answers over a pipe, so nothing starts within the write that asked. */
const pipe = (): Promise<void> => new Promise((r) => setImmediate(r));
const msg = (id: string, mode: SessionMessage['mode'] = 'normal'): SessionMessage => ({
  localId: id,
  uuid: `u-${id}`,
  mode,
  content: id,
});

function setup(
  run: (o: SdkRunOptions) => AsyncIterable<SdkEnvelope> = async function* (o) {
    yield { type: 'assistant', content: o.prompt };
    yield { type: 'result', sessionId: 's1' };
  },
) {
  const seen: SdkRunOptions[] = [];
  const events: SessionEvent[] = [];
  const session = sessionOverRun(
    {
      run: (o) => {
        seen.push(o);
        return run(o);
      },
    },
    opts,
  );
  session.onEvent((e) => events.push(e));
  const idle = () =>
    new Promise<void>((resolve) => {
      const check = (): void =>
        events.some((e) => e.type === 'idle') ? resolve() : void setTimeout(check, 1);
      check();
    });
  return { session, seen, events, idle };
}

describe('a session over one-message runs', () => {
  it('runs messages in order, in one session id, and is idle after the last', async () => {
    const { session, seen, events, idle } = setup();
    session.send(msg('a'));
    session.send(msg('b'));
    await idle();
    expect(seen.map((o) => o.prompt)).toEqual(['a', 'b']);
    expect(seen[1]!.resumeSessionId).toBe('s1');
    expect(events.map((e) => e.type)).toEqual([
      'busy',
      'started',
      'output',
      'output',
      'completed',
      'started',
      'output',
      'output',
      'completed',
      'idle',
    ]);
  });

  it('withdraws a message that has not started, and not one that has', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { session, events, idle } = setup(async function* (o) {
      if (o.prompt === 'a') await gate;
      yield { type: 'result' };
    });
    session.send(msg('a'));
    session.send(msg('b'));
    await pipe();
    expect(await session.cancel('u-b')).toBe(true);
    expect(await session.cancel('u-a')).toBe(false);
    release();
    await idle();
    expect(events.filter((e) => e.type === 'started')).toHaveLength(1);
  });

  it('a now message interrupts the running one and goes first', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { session, seen, idle } = setup(async function* (o) {
      if (o.prompt === 'a') await gate.then(() => undefined);
      if (!o.abortController.signal.aborted) yield { type: 'result' };
    });
    session.send(msg('a'));
    session.send(msg('b'));
    await pipe();
    session.send(msg('now', 'now'));
    release();
    await idle();
    expect(seen.map((o) => o.prompt)).toEqual(['a', 'now', 'b']);
    expect(seen[0]!.abortController.signal.aborted).toBe(true);
  });

  it('stop ends the running message, drops the rest, and resolves at idle', async () => {
    const { session, seen } = setup(async function* (o) {
      await new Promise<void>((r) => o.abortController.signal.addEventListener('abort', () => r()));
    });
    session.send(msg('a'));
    session.send(msg('b'));
    await pipe();
    await session.stop();
    expect(seen.map((o) => o.prompt)).toEqual(['a']);
  });

  it('a throw is a failure naming what it had started, then the process is gone', async () => {
    const { session, events } = setup(async function* () {
      yield { type: 'assistant', content: 'x' };
      throw new Error('boom');
    });
    session.send(msg('a'));
    await new Promise((r) => setTimeout(r, 20));
    const failed = events.find((e) => e.type === 'failed');
    expect(failed).toMatchObject({ failure: { startedUuids: ['u-a'] } });
    expect(events.at(-1)?.type).toBe('exited');
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import {
  createVoiceSummaries,
  summaryPrompt,
  SUMMARY_DEBOUNCE_MS,
  SUMMARY_INPUT_CHARS,
  type WrittenSummary,
} from '../src/audio/voiceSummary.js';
import type { StartMessage } from '../src/audio/voiceAgent.js';

const msg = (i: number, role: 'user' | 'assistant' = 'user'): StartMessage => ({
  role,
  text: `message ${i}`,
  at: 1_000 + i,
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(opts: { active?: boolean; likelyCalled?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'voice-summary-'));
  dirs.push(dir);
  const state = {
    active: opts.active ?? true,
    likelyCalled: opts.likelyCalled ?? true,
    earlier: [msg(1), msg(2)],
  };
  const timers: Array<{ cb: () => void; ms: number; cleared: boolean }> = [];
  const write = vi.fn(
    async (_chatId: string, earlier: StartMessage[]): Promise<WrittenSummary> => ({
      text: `summary of ${earlier.length}`,
      costUsd: 0.004,
    }),
  );
  const logger = pino({ level: 'silent' });
  const info = vi.spyOn(logger, 'info');
  const error = vi.spyOn(logger, 'error');
  const summaries = createVoiceSummaries({
    dirForChat: () => dir,
    isActive: () => state.active,
    isLikelyCalled: () => state.likelyCalled,
    earlier: () => state.earlier,
    write,
    logger,
    setTimer: (cb, ms) => {
      const t = { cb, ms, cleared: false };
      timers.push(t);
      return t as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (t) => {
      (t as unknown as { cleared: boolean }).cleared = true;
    },
  });
  /** Fire the pending debounce timer and let the job finish. */
  const fire = async (): Promise<void> => {
    const t = [...timers].reverse().find((x) => !x.cleared);
    if (!t) throw new Error('no timer pending');
    t.cleared = true;
    t.cb();
    await vi.waitFor(() => expect(existsSync(join(dir, 'voice-summary.json'))).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
  };
  return { dir, state, timers, write, summaries, info, error, fire };
}

describe('voice summary prompt', () => {
  it('names the roles, keeps the newest within the cap and says when the oldest are left out', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      role: 'user' as const,
      text: `m${i}end ` + 'x'.repeat(3_000),
      at: i,
    }));
    const prompt = summaryPrompt(many);
    expect(prompt).toContain('at most 200 words');
    expect(prompt).toContain('(The oldest messages are left out.)');
    expect(prompt.length).toBeLessThan(SUMMARY_INPUT_CHARS + 2_000);
    expect(prompt).toContain('m39end');
    expect(prompt).not.toContain('m0end');
    expect(summaryPrompt([msg(1), msg(2, 'assistant')])).toMatch(
      /User: message 1\nAgent: message 2/,
    );
  });
});

/** The summary text on disk beside the chat, or null. */
const stored = (dir: string): string | null => {
  const path = join(dir, 'voice-summary.json');
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as { text: string }).text
    : null;
};

describe('stored voice summary', () => {
  it('has none for a chat that has never had one', () => {
    expect(stored(setup().dir)).toBeNull();
  });

  it('a turn ending starts one debounced job, writes the summary beside the chat and logs its cost', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    expect(t.timers).toHaveLength(1);
    expect(t.timers[0]!.ms).toBe(SUMMARY_DEBOUNCE_MS);
    expect(t.write).not.toHaveBeenCalled();
    await t.fire();
    expect(t.write).toHaveBeenCalledOnce();
    expect(stored(t.dir)).toBe('summary of 2');
    expect(JSON.parse(readFileSync(join(t.dir, 'voice-summary.json'), 'utf8'))).toMatchObject({
      text: 'summary of 2',
      earlierCount: 2,
    });
    expect(t.info).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'c1', costUsd: 0.004, messages: 2 }),
      'voice summary: refreshed',
    );
  });

  it('a turn no person started does not refresh; the call writes it instead', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', false);
    expect(t.timers).toHaveLength(0);
    expect(t.write).not.toHaveBeenCalled();
    expect(await t.summaries.forCall('c1')).toBe('summary of 2');
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('a machine turn does not cancel the refresh a person turn started', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    t.summaries.turnEnded('c1', false);
    expect(t.timers.filter((x) => !x.cleared)).toHaveLength(1);
    await t.fire();
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('a burst of turns makes one job', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    t.summaries.turnEnded('c1', true);
    t.summaries.turnEnded('c1', true);
    expect(t.timers.filter((x) => !x.cleared)).toHaveLength(1);
    await t.fire();
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('writes nothing when the chat has no new content beyond what the summary covers', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    await t.fire();
    t.summaries.turnEnded('c1', true);
    t.timers[t.timers.length - 1]!.cb();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.write).toHaveBeenCalledOnce();
    // New content beyond the window does refresh.
    t.state.earlier = [msg(1), msg(2), msg(3)];
    t.summaries.turnEnded('c1', true);
    t.timers[t.timers.length - 1]!.cb();
    await vi.waitFor(() => expect(stored(t.dir)).toBe('summary of 3'));
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it('a chat with nothing before the recent window has no summary and runs no job', async () => {
    const t = setup();
    t.state.earlier = [];
    t.summaries.turnEnded('c1', true);
    t.timers[0]!.cb();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.write).not.toHaveBeenCalled();
    expect(stored(t.dir)).toBeNull();
  });

  it('a hidden or archived chat is not refreshed', async () => {
    const t = setup({ active: false });
    t.summaries.turnEnded('c1', true);
    expect(t.timers).toHaveLength(0);
    // Hidden during the wait: the job does not run.
    t.state.active = true;
    t.summaries.turnEnded('c1', true);
    t.state.active = false;
    t.timers[0]!.cb();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.write).not.toHaveBeenCalled();
  });

  it('a failed job is logged loudly and leaves the stored summary as it was', async () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    await t.fire();
    t.state.earlier = [msg(1), msg(2), msg(3)];
    t.write.mockRejectedValueOnce(new Error('every small-job model failed'));
    t.summaries.turnEnded('c1', true);
    t.timers[t.timers.length - 1]!.cb();
    await vi.waitFor(() => expect(t.error).toHaveBeenCalled());
    expect(t.error.mock.calls[0]![0]).toMatchObject({ err: 'every small-job model failed' });
    expect(stored(t.dir)).toBe('summary of 2');
  });

  it('a turn ending while a job runs is refreshed again afterwards', async () => {
    const t = setup();
    let release!: (w: WrittenSummary) => void;
    t.write.mockImplementationOnce(() => new Promise((r) => (release = r)));
    t.summaries.turnEnded('c1', true);
    t.timers[0]!.cb();
    await vi.waitFor(() => expect(t.write).toHaveBeenCalledOnce());
    t.state.earlier = [msg(1), msg(2), msg(3)];
    t.summaries.turnEnded('c1', true);
    t.timers[1]!.cb(); // fires mid-job: queued, not run alongside
    expect(t.write).toHaveBeenCalledOnce();
    release({ text: 'first', costUsd: null });
    await vi.waitFor(() => expect(t.timers).toHaveLength(3));
    t.timers[2]!.cb();
    await vi.waitFor(() => expect(stored(t.dir)).toBe('summary of 3'));
  });

  it('an unreadable stored file reads as none, loudly, and is rewritten by the next refresh', async () => {
    const t = setup();
    writeFileSync(join(t.dir, 'voice-summary.json'), '{not json');
    t.state.earlier = [];
    expect(await t.summaries.forCall('c1')).toBeNull();
    expect(t.error).toHaveBeenCalled();
    t.state.earlier = [msg(1), msg(2)];
    t.summaries.turnEnded('c1', true);
    t.timers[0]!.cb();
    await vi.waitFor(() => expect(stored(t.dir)).toBe('summary of 2'));
    expect(existsSync(join(t.dir, 'voice-summary.json.tmp'))).toBe(false);
  });

  it('stop cancels the pending refreshes', () => {
    const t = setup();
    t.summaries.turnEnded('c1', true);
    t.summaries.stop();
    expect(t.timers[0]!.cleared).toBe(true);
  });
});

describe('which chats are kept ready', () => {
  it('a turn ending on a chat not likely to be called starts no refresh', async () => {
    const t = setup({ likelyCalled: false });
    t.summaries.turnEnded('c1', true);
    expect(t.timers).toHaveLength(0);
    // Became unlikely during the wait: the job does not run.
    t.state.likelyCalled = true;
    t.summaries.turnEnded('c1', true);
    t.state.likelyCalled = false;
    t.timers[0]!.cb();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.write).not.toHaveBeenCalled();
  });
});

describe('a call starting', () => {
  it('writes the summary and waits for it when the chat has none, logging how long it took', async () => {
    const t = setup({ likelyCalled: false });
    expect(await t.summaries.forCall('c1')).toBe('summary of 2');
    expect(stored(t.dir)).toBe('summary of 2');
    expect(t.info).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 'c1',
        trigger: 'call',
        ms: expect.any(Number),
        costUsd: 0.004,
      }),
      'voice summary: refreshed',
    );
  });

  it('does not wait when a summary exists, even a stale one', async () => {
    const t = setup({ likelyCalled: false });
    await t.summaries.forCall('c1');
    t.state.earlier = [msg(1), msg(2), msg(3)];
    expect(await t.summaries.forCall('c1')).toBe('summary of 2');
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('shares a refresh already writing instead of starting a second job', async () => {
    const t = setup();
    let release!: (w: WrittenSummary) => void;
    t.write.mockImplementationOnce(() => new Promise((r) => (release = r)));
    t.summaries.turnEnded('c1', true);
    t.timers[0]!.cb();
    await vi.waitFor(() => expect(t.write).toHaveBeenCalledOnce());
    const call = t.summaries.forCall('c1');
    release({ text: 'shared', costUsd: null });
    expect(await call).toBe('shared');
    expect(t.write).toHaveBeenCalledOnce();
  });

  it('a chat with no earlier messages has none and runs no job', async () => {
    const t = setup({ likelyCalled: false });
    t.state.earlier = [];
    expect(await t.summaries.forCall('c1')).toBeNull();
    expect(t.write).not.toHaveBeenCalled();
  });

  it('a failed write is logged loudly and the call starts without a summary', async () => {
    const t = setup({ likelyCalled: false });
    t.write.mockRejectedValueOnce(new Error('every small-job model failed'));
    expect(await t.summaries.forCall('c1')).toBeNull();
    expect(t.error.mock.calls[0]![0]).toMatchObject({
      trigger: 'call',
      err: 'every small-job model failed',
    });
  });
});

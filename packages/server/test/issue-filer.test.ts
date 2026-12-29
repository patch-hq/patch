import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { IssueFiler, hostTurnFailureReport } from '../src/issue-filer.js';
import { scrub } from '../src/issue-scrub.js';

describe('scrub', () => {
  it('removes a 39-character Google API key', () => {
    expect(scrub(`key AIza${'b'.repeat(35)} refused`)).toBe('key <token> refused');
  });

  it('removes paths, emails, urls, ips and credentials', () => {
    const out = scrub(
      'ENOENT /home/tom/projects/x/a.ts by tom.chambers@gmail.com at https://patch.example.me/api?k=1 ' +
        'from 10.0.0.12 with ' +
        ['gh', 'p_'].join('') +
        'abcdefghijklmnopqrstuvwxyz0123 and Authorization: Bearer abcdef123456',
    );
    expect(out).not.toMatch(/tom|gmail|patch\.example|10\.0\.0|ghp_|abcdef123456/);
    expect(out).toContain('~/projects/x/a.ts');
  });
  it('removes uuids and long opaque ids', () => {
    expect(
      scrub('chat 123e4567-e89b-12d3-a456-426614174000 and deadbeefdeadbeefdeadbeefdeadbeef'),
    ).toBe('chat <id> and <id>');
  });
});

describe('IssueFiler', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-filer-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function make(fetchImpl: typeof fetch, token: string | null = 'tok') {
    return new IssueFiler({
      dataDir: dir,
      logger: pino({ level: 'silent' }),
      repo: 'o/r',
      token: token ?? undefined,
      version: '1.2.3',
      fetch: fetchImpl,
    });
  }
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('is off by default and files nothing', async () => {
    const f = vi.fn();
    const filer = make(f as unknown as typeof fetch);
    expect(filer.status().enabled).toBe(false);
    filer.reportAuto({ kind: 'server-error', message: 'boom' });
    await filer.flush();
    expect(f).not.toHaveBeenCalled();
    expect(filer.status().pending).toBe(0);
  });

  it('starts disabled and warns when issue-reporting.json is corrupt', () => {
    const warn = vi.fn();
    const logger = { ...pino({ level: 'silent' }), warn } as unknown as pino.Logger;
    for (const bad of ['', '{"enabled": tr', 'null', 'garbage']) {
      warn.mockClear();
      writeFileSync(join(dir, 'issue-reporting.json'), bad);
      const filer = new IssueFiler({
        dataDir: dir,
        logger,
        repo: 'o/r',
        token: 'tok',
        version: '1.2.3',
        fetch: vi.fn() as unknown as typeof fetch,
      });
      expect(filer.status().enabled).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('settings unreadable'),
      );
    }
  });

  it('files an automatic report once, scrubbed, and collapses repeats', async () => {
    const calls: { url: string; body?: string }[] = [];
    const f = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.body ? { body: String(init.body) } : {}) });
      if (url.includes('/search/')) return json({ items: [] });
      return json({ number: 7, html_url: 'https://github.com/o/r/issues/7' }, 201);
    });
    const filer = make(f as unknown as typeof fetch);
    filer.setEnabled(true);
    const report = {
      kind: 'server-error' as const,
      message: 'failed reading /home/tom/data/x.json',
      stack: 'Error: x\n    at read (/home/tom/app/a.ts:10:5)',
    };
    filer.reportAuto(report);
    await filer.flush();
    filer.reportAuto(report);
    await filer.flush();
    const created = calls.filter((c) => c.body);
    expect(created).toHaveLength(1);
    const body = JSON.parse(created[0]!.body!) as { title: string; body: string; labels: string[] };
    expect(body.labels).toEqual(['auto-filed', 'bug']);
    expect(body.body).not.toContain('/home/tom');
    expect(body.body).toContain('patch-fp-');
    expect(filer.status()).toMatchObject({ pending: 0, filed: 1, lastError: null });
    expect(filer.status().issues).toEqual([
      {
        number: 7,
        url: 'https://github.com/o/r/issues/7',
        title: body.title,
        count: 2,
        at: expect.any(Number),
      },
    ]);
  });

  it('files a refused entry once per chat, naming the chat, its number and both types', async () => {
    const bodies: string[] = [];
    const filer = make((async (url: string, init?: RequestInit) => {
      if (String(url).includes('/search/')) return json({ items: [] });
      bodies.push((JSON.parse(init!.body as string) as { body: string }).body);
      return json({ number: bodies.length, html_url: 'u' });
    }) as unknown as typeof fetch);
    filer.setEnabled(true);
    const refused = (chatId: string, seq: number) =>
      filer.reportAuto({
        kind: 'server-error',
        message: 'refused',
        refusedEntry: { chatId, seq, sent: 'chat.context', held: 'chat.message (user)' },
      });
    refused('01MACQZJJVTGRDK0AHNH94BM4V', 1);
    refused('01MACQZJJVTGRDK0AHNH94BM4V', 2);
    refused('01MACQZDZ10GPW7MG9NZYV7PWH', 5);
    await filer.flush();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain(
      '| Chat | 01MACQZJJVTGRDK0AHNH94BM4V |\n| Entry | 1 |\n| Host sent | chat.context |\n| Already held | chat.message (user) |',
    );
  });

  it('does not file when GitHub search already has the fingerprint', async () => {
    const f = vi.fn((url: string) =>
      url.includes('/search/')
        ? json({ items: [{ number: 3, html_url: 'https://github.com/o/r/issues/3' }] })
        : json({}, 500),
    );
    const filer = make(f as unknown as typeof fetch);
    filer.setEnabled(true);
    filer.reportAuto({ kind: 'server-error', message: 'boom' });
    await filer.flush();
    expect(f).toHaveBeenCalledTimes(1);
    expect(filer.status().pending).toBe(0);
  });

  it('keeps a report queued and says why when filing fails', async () => {
    const f = vi.fn(() => json({ message: 'nope' }, 403));
    const filer = make(f as unknown as typeof fetch);
    filer.setEnabled(true);
    filer.reportAuto({ kind: 'server-error', message: 'boom' });
    await filer.flush();
    expect(filer.status().pending).toBe(1);
    expect(filer.status().lastError).toMatch(/GitHub 403/);
  });

  it('reports a missing token instead of dropping reports', async () => {
    const filer = make(vi.fn() as unknown as typeof fetch, null);
    filer.setEnabled(true);
    filer.reportAuto({ kind: 'server-error', message: 'boom' });
    await filer.flush();
    expect(filer.status()).toMatchObject({ pending: 1, tokenConfigured: false });
    expect(filer.status().lastError).toMatch(/token/);
  });

  it('persists the switch and the queue across restarts', async () => {
    const f = vi.fn(() => json({}, 500));
    const a = make(f as unknown as typeof fetch);
    a.setEnabled(true);
    a.reportAuto({ kind: 'uncaught', message: 'died' });
    const b = make(f as unknown as typeof fetch);
    expect(b.status()).toMatchObject({ enabled: true, pending: 1 });
    expect(JSON.parse(readFileSync(join(dir, 'issue-reporting.json'), 'utf8'))).toEqual({
      enabled: true,
    });
  });

  it('files a manual report even with automatic reporting off, with its own label', async () => {
    let sent = '';
    const f = vi.fn((_u: string, init?: RequestInit) => {
      sent = String(init?.body);
      return json({ number: 9, html_url: 'https://github.com/o/r/issues/9' }, 201);
    });
    const filer = make(f as unknown as typeof fetch);
    const report = {
      kind: 'manual' as const,
      message: 'Send button dead',
      description: 'tap does nothing, mail me at a@b.co',
      route: 'chat',
    };
    const url = await filer.fileManual(report);
    expect(url).toBe('https://github.com/o/r/issues/9');
    const body = JSON.parse(sent) as { body: string; labels: string[] };
    expect(body.labels).toContain('user-reported');
    expect(body.body).toContain('Send button dead'.slice(0, 4));
    expect(body.body).not.toContain('a@b.co');
    expect(body.body).toContain('Report a bug button');
    await filer.fileManual({ ...report, byAgent: true });
    const agents = JSON.parse(sent) as typeof body;
    expect(agents.labels).toEqual(['bug', 'agent-reported']);
    expect(agents.body).toContain('Written by an agent');
    expect(agents.body).not.toContain('Report a bug button');
  });
});

describe('hostTurnFailureReport', () => {
  const err = (code: string, message: string) =>
    ({ type: 'chat.error', chatId: 'c', seq: 1, error: { code, message } }) as unknown as WireEvent;
  it('files a host turn failure', () => {
    expect(
      hostTurnFailureReport(
        err('sdk_error', 'The Claude Code process ended mid-turn without finishing'),
        'host-1',
      ),
    ).toMatchObject({ kind: 'server-error', surface: 'host' });
  });
  it('ignores a deliberate setSnoozed refusal', () => {
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          'setSnoozed: this chat has no conversation to draft a goal from, so it was not snoozed',
        ),
        'host-1',
      ),
    ).toBeNull();
  });
  it('ignores the host still reading the login shell PATH at startup', () => {
    expect(
      hostTurnFailureReport(
        err('sdk_error', 'still reading your shell’s PATH; try again in a moment'),
        'host-1',
      ),
    ).toBeNull();
  });
  it('ignores a model the ChatGPT account has no access to', () => {
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6-astra\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}',
        ),
        'host-1',
      ),
    ).toBeNull();
  });
  it('ignores a Claude subscription that has ended or is past due', () => {
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          "Claude Code returned an error result: Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at <url> (if you just paid, try again shortly)",
        ),
        'host-1',
      ),
    ).toBeNull();
  });
  it('ignores server-generated, non-sdk and limit errors', () => {
    expect(hostTurnFailureReport(err('sdk_error', 'boom'), null)).toBeNull();
    expect(hostTurnFailureReport(err('daemon_unavailable', 'lost'), 'host-1')).toBeNull();
    expect(hostTurnFailureReport(err('sdk_error', 'Usage limit reached'), 'host-1')).toBeNull();
    expect(
      hostTurnFailureReport(
        err('sdk_error', 'Claude Code process terminated by signal SIGTERM'),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          "Claude Code returned an error result: API Error: Could not load AWS credentials · Token is expired. To refresh this SSO session run 'aws sso login'",
        ),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          'Claude Code returned an error result: API Error: No response from API (waited 3m, then 10m on the retry).',
        ),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          'Claude Code returned an error result: API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
        ),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          'Claude Code returned an error result: Auto mode could not check some actions Claude tried, so they did not run: Bash. To run them, try again or use another permission mode. [auto_mode_unchecked]',
        ),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err(
          'sdk_error',
          'Claude Code returned an error result: [session_crash] error_name=AbortError api_error_status=none cause_name=none',
        ),
        'host-1',
      ),
    ).toBeNull();
    expect(
      hostTurnFailureReport(
        err('sdk_error', 'Claude Code process terminated by signal SIGSEGV'),
        'host-1',
      ),
    ).not.toBeNull();
    expect(
      hostTurnFailureReport(
        { type: 'chat.stopped', chatId: 'c' } as unknown as WireEvent,
        'host-1',
      ),
    ).toBeNull();
  });
});

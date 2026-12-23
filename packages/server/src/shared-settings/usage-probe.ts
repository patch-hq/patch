// The server reads each Claude account's usage (spec/10 § Usage): a host holds no
// token between turns, so it cannot. Each reading goes to the account states and
// to every host that chooses accounts by it.

import { fetchClaudeUsage, type ClaudeUsageReading } from '@patch/auth';
import { isAnthropicApiKey } from '@patch/wire';
import { type SettingsStore } from './store.js';

const TICK_MS = 60_000;

/** How long a reading stands: less the closer the account is to a limit. */
function intervalAfter(reading: ClaudeUsageReading | undefined): number {
  const used = Math.max(
    reading?.windows.session?.utilization ?? 0,
    reading?.windows.week?.utilization ?? 0,
  );
  if (used >= 0.9) return TICK_MS;
  if (used >= 0.75) return 3 * TICK_MS;
  return 10 * TICK_MS;
}

export class UsageProbe {
  private readonly last = new Map<string, { at: number; reading?: ClaudeUsageReading }>();
  private readonly running = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly store: SettingsStore) {}

  start(): void {
    this.timer = setInterval(() => void this.poll(), TICK_MS);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The online hosts that rely on the server's readings. */
  private readers(): string[] {
    return this.store.opts.onlineHostIds().filter((id) => this.store.heldHosts.has(id));
  }

  private async poll(): Promise<void> {
    if (this.readers().length === 0) return;
    await Promise.all(
      this.store.secrets.claude.map((a) => {
        const seen = this.last.get(a.id);
        if (seen && Date.now() - seen.at < intervalAfter(seen.reading)) return;
        return this.probe(a.id);
      }),
    );
  }

  /** Probe one account, or every one, now. */
  async refresh(accountId?: string): Promise<void> {
    const ids = accountId !== undefined ? [accountId] : this.store.secrets.claude.map((a) => a.id);
    await Promise.all(ids.map((id) => this.probe(id)));
  }

  /** A host connected: it gets what is already known. */
  sendHeld(hostId: string): void {
    for (const [accountId, { reading }] of this.last) {
      if (reading) this.send(hostId, accountId, reading);
    }
  }

  private send(hostId: string, accountId: string, reading: ClaudeUsageReading): void {
    this.store.opts.sendToHost(hostId, {
      type: 'credential.usage_reading',
      hostId,
      accountId,
      reading: { ...reading, windows: { ...reading.windows } },
    });
  }

  /** Which pool of credit the token draws on, learned from the reading for one stored without it. */
  private rememberOrganization(accountId: string, organizationId: string | undefined): void {
    const credential = this.store.secrets.claude.find((a) => a.id === accountId)?.credential;
    if (!organizationId || !credential || credential.organizationId === organizationId) return;
    credential.organizationId = organizationId;
    this.store.commit({ secrets: true });
  }

  private probe(accountId: string): Promise<void> {
    const running = this.running.get(accountId);
    if (running) return running;
    const run = this.probeOnce(accountId)
      .catch((err: unknown) => {
        this.store.opts.logger?.warn(
          { accountId, err: (err as Error).message },
          'usage probe failed',
        );
      })
      .finally(() => this.running.delete(accountId));
    this.running.set(accountId, run);
    return run;
  }

  private async probeOnce(accountId: string): Promise<void> {
    const token = this.store.secrets.claude.find((a) => a.id === accountId)?.credential
      ?.accessToken;
    // An API key has no subscription windows, and a probe of it is a paid call.
    if (token === undefined || isAnthropicApiKey(token)) return;
    this.last.set(accountId, { ...this.last.get(accountId), at: Date.now() });
    const result = await (this.store.opts.probeClaudeUsage ?? fetchClaudeUsage)(token);
    if (result.kind !== 'ok') {
      // No reading changes nothing: blank would read as "no limits".
      this.store.opts.logger?.warn(
        { accountId, kind: result.kind, reason: result.message },
        'usage probe: no reading',
      );
      return;
    }
    this.last.set(accountId, { at: Date.now(), reading: result.reading });
    this.rememberOrganization(accountId, result.reading.organizationId);
    const { session, week, overage } = result.reading.windows;
    if (session || week || overage) {
      this.store.accountStates.observeReading(accountId, {
        ...(session ? { session } : {}),
        ...(week ? { week } : {}),
        ...(overage ? { overage } : {}),
        at: result.reading.at,
      });
    }
    for (const hostId of this.readers()) this.send(hostId, accountId, result.reading);
  }
}

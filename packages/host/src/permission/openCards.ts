// The approvals this host has a card open for, and the ones it owes the server a cancel for. Kept on disk,
// so a card a restart took away is cancelled rather than left for the person to answer to nobody.

import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { ServerApiRpc } from '../accountsClient.js';
import { writeFileAtomicSync } from '../atomicWrite.js';

const CANCEL_PATH = '/api/permissions/cancel';
const Stored = z.array(z.string().min(1));

export class OpenCards {
  private readonly open = new Set<string>();
  private readonly closing: Set<string>;
  private sending: Promise<void> | undefined;

  constructor(private readonly d: { file: string; serverApi: ServerApiRpc; logger: Logger }) {
    this.closing = new Set(this.load());
  }

  /** Send the cancels owed, now or, if the server cannot be reached, when the link is next up. */
  flush(): void {
    this.settle().catch((err: unknown) =>
      this.d.logger.warn({ err }, 'approvals left open are cancelled at the next connection'),
    );
  }

  /** Written before the card is shown. */
  opened(approvalId: string): void {
    this.closing.delete(approvalId);
    this.open.add(approvalId);
    this.write();
  }

  /** The person answered, so the server has the outcome. */
  answered(approvalId: string): void {
    if (this.open.delete(approvalId)) this.write();
  }

  /** The card went away unanswered, or its approval will not be used. */
  cancel(approvalId: string): void {
    this.open.delete(approvalId);
    this.closing.add(approvalId);
    this.write();
    this.flush();
  }

  /** Every cancel owed is with the server, or this throws. A new request waits for it, so it is never given a card that is about to be cancelled. */
  async settle(): Promise<void> {
    while (this.closing.size > 0) {
      this.sending ??= this.send().finally(() => (this.sending = undefined));
      await this.sending;
    }
  }

  private async send(): Promise<void> {
    for (const approvalId of [...this.closing]) {
      const ans = await this.d.serverApi({
        method: 'POST',
        path: CANCEL_PATH,
        body: { approvalId },
      });
      if (ans.status >= 400) {
        this.d.logger.error(
          { approvalId, status: ans.status, body: ans.body },
          'the server refused to cancel an approval; it ends by itself within the hour',
        );
      }
      this.closing.delete(approvalId);
      this.write();
    }
  }

  private load(): string[] {
    if (!existsSync(this.d.file)) return [];
    try {
      return Stored.parse(JSON.parse(readFileSync(this.d.file, 'utf8')));
    } catch (err) {
      this.d.logger.error(
        { err, file: this.d.file },
        'the open approvals could not be read; they end by themselves within the hour',
      );
      return [];
    }
  }

  private write(): void {
    writeFileAtomicSync(this.d.file, JSON.stringify([...this.open, ...this.closing]));
  }
}

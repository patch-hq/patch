// The approvals this host owes the server a cancel for. Kept on disk until the server has each, so an approval
// whose card has gone is never used.

import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { ServerApiRpc } from '../accountsClient.js';
import { writeFileAtomicSync } from '../atomicWrite.js';

const CANCEL_PATH = '/api/permissions/cancel';
const Stored = z.array(z.string().min(1));

export class OwedCancels {
  private readonly closing: Set<string>;
  private sending: Promise<void> | undefined;

  constructor(private readonly d: { file: string; serverApi: ServerApiRpc; logger: Logger }) {
    this.closing = new Set(this.load());
  }

  /** Send the cancels owed, now or, if the server cannot be reached, when the link is next up. */
  flush(): void {
    this.settle().catch((err: unknown) =>
      this.d.logger.warn(
        { err },
        'approvals no longer wanted are cancelled at the next connection',
      ),
    );
  }

  /** The card went away unanswered, or its approval will not be used. */
  cancel(approvalId: string): void {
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
        'the cancels owed could not be read; those approvals end by themselves within the hour',
      );
      return [];
    }
  }

  private write(): void {
    writeFileAtomicSync(this.d.file, JSON.stringify([...this.closing]));
  }
}

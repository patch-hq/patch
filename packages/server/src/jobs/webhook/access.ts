// Which chats may use webhooks beyond listing them (spec/08 § Chat access):
// `<dataDir>/webhook-access.json`, written atomically. Absent means the
// default, Chats I allow with nobody on the list.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_WEBHOOK_ACCESS, WebhookAccess } from '@patch/wire/jobs';

export class AccessStore {
  private readonly path: string;
  private current: WebhookAccess;

  constructor(
    dataDir: string,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.path = join(dataDir, 'webhook-access.json');
    if (!existsSync(this.path)) {
      this.current = { ...DEFAULT_WEBHOOK_ACCESS, chatIds: [] };
      return;
    }
    // A setting that decides who can read secrets: unreadable stops the boot rather than reading as a default.
    const parsed = WebhookAccess.safeParse(JSON.parse(readFileSync(this.path, 'utf8')));
    if (!parsed.success)
      throw new Error(`${this.path} is not an access file: ${parsed.error.message}`);
    this.current = parsed.data;
  }

  get(): WebhookAccess {
    return { mode: this.current.mode, chatIds: [...this.current.chatIds] };
  }

  set(next: WebhookAccess): WebhookAccess {
    this.current = { mode: next.mode, chatIds: [...new Set(next.chatIds)] };
    this.write();
    return this.get();
  }

  allows(chatId: string): boolean {
    return this.current.mode === 'any' || this.current.chatIds.includes(chatId);
  }

  allow(chatId: string): WebhookAccess {
    if (this.current.chatIds.includes(chatId)) return this.get();
    return this.set({ ...this.current, chatIds: [...this.current.chatIds, chatId] });
  }

  private write(): void {
    const tmp = `${this.path}.tmp-${process.pid}-${this.nowMs()}`;
    writeFileSync(tmp, JSON.stringify(this.current, null, 2), 'utf8');
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, this.path);
  }
}

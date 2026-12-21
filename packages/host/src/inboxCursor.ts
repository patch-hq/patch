// How far this host has applied the server's inbox (spec/02 § Host inbox).
//
// The server numbers what it owes the host, sends each entry with its position
// until the host acknowledges it, and names the inbox with an epoch. The host
// applies a position once: it remembers the highest it has applied, on disk, so a
// resend after either side restarts is acknowledged and not run again. A
// different epoch is a different inbox (the server's was replaced), numbered from
// the start.

import { existsSync, readFileSync } from 'node:fs';
import { writeFileDurable } from '@patch/wire/numbered-log';

interface Saved {
  epoch: string;
  through: number;
}

export class InboxCursor {
  private saved: Saved = { epoch: '', through: -1 };

  constructor(private readonly path: string) {
    if (existsSync(path)) {
      // Damaged, it cannot be guessed at: a wrong guess applies a message twice or skips one.
      this.saved = JSON.parse(readFileSync(path, 'utf8')) as Saved;
    }
  }

  /** The inbox the server is sending from is this one; a different one starts again. */
  begin(epoch: string): void {
    if (this.saved.epoch === epoch) return;
    this.saved = { epoch, through: -1 };
    this.save();
  }

  /** The highest position applied in the current epoch; -1 before the first. */
  through(): number {
    return this.saved.through;
  }

  /** What a frame made now says of the inbox: absent before any inbox has been seen. */
  stamp(): { epoch: string; through: number } | undefined {
    return this.saved.epoch === ''
      ? undefined
      : { epoch: this.saved.epoch, through: this.saved.through };
  }

  /** This position has been applied. Durable when it returns. */
  applied(position: number): void {
    if (position <= this.saved.through) return;
    this.saved.through = position;
    this.save();
  }

  private save(): void {
    writeFileDurable(this.path, JSON.stringify(this.saved));
  }
}

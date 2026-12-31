// Whose version of a page this is, which decides whether it may send to its chat by itself
// (spec/14 § Artifacts — Page actions).
//
// Beside a page is kept the hash of the version an agent published, or the user allowed. A page
// that is no longer that version was changed by something else, so the user is asked first. A
// template is a page here like any other, and what is made from one unchanged is as trusted as it is.
//
// NO FALLBACK: a malformed file throws.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PageAskWhy } from '@patch/wire';
import { z } from 'zod';

const Kept = z
  .object({
    /** The version that may send by itself. */
    sha256: z.string().optional(),
    /** The user turned sending by itself off: no version may until they allow it again. */
    off: z.literal(true).optional(),
  })
  .strict();
type Kept = z.infer<typeof Kept>;

export interface PageStanding {
  /** Why the user is asked before it sends; null when it may send by itself. */
  why: PageAskWhy | null;
  /** The version this was said of. */
  version: string;
}

export class PageTrust {
  constructor(private readonly dir: string) {}

  private file(chatId: string, artifactId: string): string {
    return join(this.dir, chatId, `${artifactId}.sends.json`);
  }

  private kept(chatId: string, artifactId: string): Kept {
    const f = this.file(chatId, artifactId);
    return existsSync(f) ? Kept.parse(JSON.parse(readFileSync(f, 'utf8'))) : {};
  }

  private keep(chatId: string, artifactId: string, kept: Kept): void {
    const f = this.file(chatId, artifactId);
    writeFileSync(`${f}.tmp`, JSON.stringify(kept), 'utf8');
    renameSync(`${f}.tmp`, f);
  }

  version(chatId: string, artifactId: string): string {
    return createHash('sha256')
      .update(readFileSync(join(this.dir, chatId, `${artifactId}.html`)))
      .digest('hex');
  }

  standing(chatId: string, artifactId: string): PageStanding {
    const { sha256, off } = this.kept(chatId, artifactId);
    const version = this.version(chatId, artifactId);
    const why = off ? 'off' : sha256 === version ? null : sha256 ? 'changed' : 'unknown';
    return { why, version };
  }

  /** The page as it is now is an agent's own. One the user turned off stays off. */
  vouch(chatId: string, artifactId: string): void {
    this.keep(chatId, artifactId, {
      ...this.kept(chatId, artifactId),
      sha256: this.version(chatId, artifactId),
    });
  }

  /** The user's answer: this version may send by itself. */
  allow(chatId: string, artifactId: string): void {
    this.keep(chatId, artifactId, { sha256: this.version(chatId, artifactId) });
  }

  /** The user's answer: ask before every one. */
  turnOff(chatId: string, artifactId: string): void {
    this.keep(chatId, artifactId, { ...this.kept(chatId, artifactId), off: true });
  }
}

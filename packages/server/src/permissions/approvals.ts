// The approvals people are asked for: one file each, so an open card survives a restart. Every change of
// state is one synchronous step, on disk before it takes effect, so two answers or two uses cannot both win.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import { SensitiveCard, SensitiveUse, type SensitiveRefusalCode } from '@patch/wire';
import { SCOPES } from '../caller/caller.js';
import { writeAtomic } from '../shared-settings/store.js';

/** How long an answer counts. A question waits until it is answered or withdrawn. */
export const APPROVAL_LIFE_MS = 60 * 60_000;
export const MAX_WAITING_PER_CHAT = 10;
export const MAX_WAITING = 100;

const Approval = z
  .object({
    id: z.string().uuid(),
    /** The computer whose agent asked, the only one that may use or cancel it. */
    hostId: z.string(),
    /** The chat that asked. */
    chatId: z.string(),
    /** The chat the card is shown on: the asking chat, or the one its subagent belongs to. */
    cardChatId: z.string(),
    /** Good until that chat's turn or its hour ends, for the chat its card is on and that chat's subagents, not for one use. */
    lasts: z.literal(true).optional(),
    /** Of exactly what would run. */
    digest: z.string(),
    uses: z.array(SensitiveUse).nonempty(),
    /** The scopes the request itself needs, any one of them. */
    scopes: z.array(z.enum(SCOPES)).optional(),
    card: SensitiveCard,
    /** When the hour ends: from the answer, once there is one. */
    expiresAt: z.number(),
    state: z.enum(['waiting', 'approved', 'denied', 'used']),
    /** The app that approved it. */
    approvedBy: z.string().optional(),
  })
  .strict();
export type Approval = z.infer<typeof Approval>;

export type Asked = Pick<
  Approval,
  'hostId' | 'chatId' | 'cardChatId' | 'lasts' | 'digest' | 'uses' | 'scopes' | 'card'
>;
/** What a request must match to use an approval. */
export type Use = Pick<Approval, 'hostId' | 'chatId' | 'cardChatId' | 'digest'>;

const matches = (a: Approval, use: Use): boolean =>
  a.hostId === use.hostId &&
  a.digest === use.digest &&
  (a.lasts ? a.cardChatId === use.cardChatId : a.chatId === use.chatId);

export class Approvals {
  private readonly byId: Map<string, Approval>;

  constructor(
    private readonly dir: string,
    private readonly now: () => number,
    logger: Pick<Logger, 'error'>,
  ) {
    mkdirSync(dir, { recursive: true });
    const found: Approval[] = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      try {
        found.push(Approval.parse(JSON.parse(readFileSync(path, 'utf8'))));
      } catch (err) {
        logger.error({ err, path }, 'an approval could not be read: it counts as never given');
        rmSync(path);
      }
    }
    this.byId = new Map(found.sort((a, b) => a.expiresAt - b.expiresAt).map((a) => [a.id, a]));
  }

  /** The open question for this request: the one already waiting for the identical request, or a new one. */
  open(asked: Asked): Approval | 'approval_too_many' {
    this.dropExpired();
    const waiting = [...this.byId.values()].filter((a) => a.state === 'waiting');
    const same = waiting.find((a) => matches(a, asked));
    if (same) return same;
    const onChat = waiting.filter((a) => a.cardChatId === asked.cardChatId);
    if (waiting.length >= MAX_WAITING || onChat.length >= MAX_WAITING_PER_CHAT) {
      return 'approval_too_many';
    }
    return this.save({
      id: randomUUID(),
      ...asked,
      expiresAt: this.now() + APPROVAL_LIFE_MS,
      state: 'waiting',
    });
  }

  /** The approval, while it is still waiting for a person. */
  waiting(id: string): Approval | undefined {
    const found = this.byId.get(id);
    return found?.state === 'waiting' ? found : undefined;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** Records a person's answer. False when there was no longer a question to answer. */
  answer(id: string, by: { approvedBy: string } | 'denied'): boolean {
    const found = this.waiting(id);
    if (!found) return false;
    this.save({
      ...found,
      expiresAt: this.now() + APPROVAL_LIFE_MS,
      ...(by === 'denied' ? { state: 'denied' } : { state: 'approved', ...by }),
    });
    return true;
  }

  /** Uses up the approval a repeated request names. */
  use(id: string, use: Use): Approval | SensitiveRefusalCode {
    const found = this.byId.get(id);
    if (!found || !matches(found, use)) return 'approval_not_given';
    if (found.state === 'used') return 'approval_used';
    if (found.state === 'denied') return 'approval_denied';
    if (this.expired(found)) return 'approval_expired';
    if (found.state === 'waiting') return 'approval_not_given';
    return this.spent(found);
  }

  /** Uses an approval given before, after the request that asked for it had ended or one that lasts, if it still `counts`. */
  useGiven(use: Use, counts: (a: Approval) => boolean = () => true): Approval | undefined {
    const found = [...this.byId.values()].find(
      (a) => a.state === 'approved' && !this.expired(a) && matches(a, use) && counts(a),
    );
    return found && this.spent(found);
  }

  /** Nothing the chat was given for longer than one use counts any more. A question still open can be kept. */
  endLasting(cardChatId: string, { keepOpen }: { keepOpen: boolean }): void {
    for (const a of [...this.byId.values()]) {
      if (!a.lasts || a.cardChatId !== cardChatId) continue;
      if (a.state !== 'waiting' || !keepOpen) this.drop(a.id);
    }
  }

  /** The card went away on the computer that asked: nothing given to it, or later answered on it, counts. */
  cancel(id: string, hostId: string): boolean {
    const found = this.byId.get(id);
    if (found?.hostId !== hostId || (found.state !== 'waiting' && found.state !== 'approved')) {
      return false;
    }
    this.drop(id);
    return true;
  }

  private spent(a: Approval): Approval {
    return a.lasts ? a : this.save({ ...a, state: 'used' });
  }

  private expired(a: Approval): boolean {
    return a.state !== 'waiting' && a.expiresAt <= this.now();
  }

  private dropExpired(): void {
    for (const a of [...this.byId.values()]) if (this.expired(a)) this.drop(a.id);
  }

  private save(a: Approval): Approval {
    writeAtomic(this.file(a.id), JSON.stringify(a), 0o600);
    this.byId.set(a.id, a);
    return a;
  }

  private drop(id: string): void {
    rmSync(this.file(id));
    this.byId.delete(id);
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }
}

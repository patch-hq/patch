// The approvals people are asked for: one file each, so an open card survives a restart, and none ends by
// itself: a request waits until it is answered, and an answer until the host uses it or cancels it. Every
// change of state is one synchronous step, on disk before it takes effect, so two answers or two uses cannot both win.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AccessCard, LevelOffer, Use, type RefusalCode } from '@patch/wire/access';
import { writeAtomic } from '../shared-settings/store.js';

export const MAX_PER_CHAT = 10;
/** For a job or subscription on Always ask, however many chats it starts. */
export const MAX_PER_JOB = 10;
export const MAX_PER_ACCOUNT = 100;

const Approval = z
  .object({
    id: z.string().uuid(),
    /** The computer whose agent asked, the only one that may use or cancel it. */
    hostId: z.string(),
    /** The chat that asked. */
    chatId: z.string(),
    /** The chat the card is shown on: the asking chat, or the one its subagent belongs to. */
    cardChatId: z.string(),
    /** Good until that chat's turn ends, for the chat its card is on and that chat's subagents, not for one use. */
    lasts: z.literal(true).optional(),
    /** Of exactly what would run. */
    digest: z.string(),
    uses: z.array(Use).nonempty(),
    card: AccessCard,
    /** The wider levels the person was offered: an answer names one of these or none. */
    levels: z.array(LevelOffer),
    /** The job or subscription whose run asked, from the server's own record of the run. */
    job: z.string().optional(),
    /** Outside content started the turn that asked. */
    restricted: z.literal(true).optional(),
    state: z.enum(['waiting', 'approved', 'denied', 'used']),
    /** The app that approved it. */
    approvedBy: z.string().optional(),
  })
  .strict();
export type Approval = z.infer<typeof Approval>;

export type Asked = Pick<
  Approval,
  | 'hostId'
  | 'chatId'
  | 'cardChatId'
  | 'lasts'
  | 'digest'
  | 'uses'
  | 'card'
  | 'levels'
  | 'job'
  | 'restricted'
>;
/** What a request must match to use an approval. */
export type Spend = Pick<Approval, 'hostId' | 'chatId' | 'cardChatId' | 'digest'>;

const matches = (a: Approval, use: Spend): boolean =>
  a.hostId === use.hostId &&
  a.digest === use.digest &&
  (a.lasts ? a.cardChatId === use.cardChatId : a.chatId === use.chatId);

export class Approvals {
  private readonly byId: Map<string, Approval>;

  constructor(
    private readonly dir: string,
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
    this.byId = new Map(found.map((a) => [a.id, a]));
  }

  /** The question already open for the identical request, waiting or answered and not yet used, or a new one. */
  open(asked: Asked): Approval | 'approval_too_many' {
    const live = [...this.byId.values()].filter(
      (a) => a.state === 'waiting' || a.state === 'approved',
    );
    const same = live.find((a) => matches(a, asked));
    if (same) return same;
    if (
      live.length >= MAX_PER_ACCOUNT ||
      live.filter((a) => a.cardChatId === asked.cardChatId).length >= MAX_PER_CHAT ||
      (asked.job !== undefined && live.filter((a) => a.job === asked.job).length >= MAX_PER_JOB)
    ) {
      return 'approval_too_many';
    }
    return this.save({ id: randomUUID(), ...asked, state: 'waiting' });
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
      ...(by === 'denied' ? { state: 'denied' } : { state: 'approved', ...by }),
    });
    return true;
  }

  /** Uses up the approval a repeated request names. */
  use(id: string, use: Spend): Approval | RefusalCode {
    const found = this.byId.get(id);
    if (!found || !matches(found, use)) return 'approval_not_given';
    if (found.state === 'used') return 'approval_used';
    if (found.state === 'denied') return 'approval_denied';
    if (found.state === 'waiting') return 'approval_not_given';
    return this.spent(found);
  }

  /** The turn ended: nothing the chat was given for longer than one use counts any more. A question still open can be kept. */
  endLasting(cardChatId: string, { keepOpen }: { keepOpen: boolean }): void {
    for (const a of [...this.byId.values()]) {
      if (!a.lasts || a.cardChatId !== cardChatId) continue;
      if (a.state !== 'waiting' || !keepOpen) this.drop(a.id);
    }
  }

  /** The chat ended: nothing asked on its card, or answered, counts. Returns what was open, for the host and the apps to be told. */
  forgetChat(cardChatId: string): Approval[] {
    const forgotten = [...this.byId.values()].filter((a) => a.cardChatId === cardChatId);
    for (const a of forgotten) this.drop(a.id);
    return forgotten;
  }

  /** The card went away on the computer that asked: nothing given to it, or later answered on it, counts. Said twice, it is said once. */
  cancel(id: string, hostId: string): boolean {
    if (this.byId.get(id)?.hostId !== hostId) return false;
    this.drop(id);
    return true;
  }

  private spent(a: Approval): Approval {
    return a.lasts ? a : this.save({ ...a, state: 'used' });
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

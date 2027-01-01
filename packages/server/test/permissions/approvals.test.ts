import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cardOf } from '@patch/wire/access';
import {
  Approvals,
  MAX_PER_ACCOUNT,
  MAX_PER_CHAT,
  MAX_PER_JOB,
  type Approval,
  type Asked,
} from '../../src/permissions/approvals.js';

let dir: string;
const logger = { error: vi.fn() };
const load = () => new Approvals(dir, logger);

const uses: Asked['uses'] = [{ request: 'chat.stop', subject: { chat: 'other' } }];
const asked = (over: Partial<Asked> = {}): Asked => ({
  hostId: 'h1',
  chatId: 'c1',
  cardChatId: 'c1',
  digest: 'd1',
  uses,
  levels: [],
  card: cardOf(uses as never, {
    chat: () => 'Other',
    computer: () => undefined,
    account: () => undefined,
  }),
  ...over,
});
const opened = (ledger: Approvals, over?: Partial<Asked>): Approval => {
  const a = ledger.open(asked(over));
  if (typeof a === 'string') throw new Error(a);
  return a;
};
const yes = { approvedBy: 'phone' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'approvals-'));
  logger.error.mockClear();
});

describe('one approval', () => {
  it('is used once, after a person approves it', () => {
    const l = load();
    const a = opened(l);
    expect(l.use(a.id, a)).toBe('approval_not_given');
    expect(l.answer(a.id, yes)).toBe(true);
    expect(l.use(a.id, a)).toMatchObject({ state: 'used', approvedBy: 'phone' });
    expect(l.use(a.id, a)).toBe('approval_used');
  });

  it('takes the first answer only', () => {
    const l = load();
    const a = opened(l);
    expect(l.answer(a.id, 'denied')).toBe(true);
    expect(l.answer(a.id, yes)).toBe(false);
    expect(l.use(a.id, a)).toBe('approval_denied');
  });

  it('is spent only on the exact request, by the chat and computer that asked', () => {
    const l = load();
    const a = opened(l);
    l.answer(a.id, yes);
    expect(l.use(a.id, { ...a, digest: 'other' })).toBe('approval_not_given');
    expect(l.use(a.id, { ...a, chatId: 'c2' })).toBe('approval_not_given');
    expect(l.use(a.id, { ...a, hostId: 'h2' })).toBe('approval_not_given');
    expect(l.use(a.id, a)).toMatchObject({ state: 'used' });
  });

  it('never ends by itself', () => {
    const l = load();
    const a = opened(l);
    l.answer(a.id, yes);
    expect(load().use(a.id, a)).toMatchObject({ state: 'used' });
  });
});

describe('the same request asked again', () => {
  it('gets the same approval while it waits, and after it was allowed and before it ran', () => {
    const l = load();
    const a = opened(l);
    expect(opened(l).id).toBe(a.id);
    l.answer(a.id, yes);
    expect(opened(l).id).toBe(a.id);
    l.use(a.id, a);
    expect(opened(l).id).not.toBe(a.id);
  });
});

describe('what it survives', () => {
  it('a restart', () => {
    const a = opened(load());
    expect(load().waiting(a.id)).toMatchObject({ id: a.id });
  });

  it('a file it cannot read is dropped, loudly', () => {
    opened(load());
    writeFileSync(join(dir, 'x.json'), '{');
    expect(load().has('x')).toBe(false);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

describe('cancelling', () => {
  it('is said once or twice alike, and only by the computer that asked', () => {
    const l = load();
    const a = opened(l);
    expect(l.cancel(a.id, 'h2')).toBe(false);
    expect(l.cancel(a.id, 'h1')).toBe(true);
    expect(l.cancel(a.id, 'h1')).toBe(false);
    expect(l.has(a.id)).toBe(false);
  });

  it('frees the limits', () => {
    const l = load();
    const all = Array.from({ length: MAX_PER_CHAT }, (_, i) => opened(l, { digest: `d${i}` }));
    expect(l.open(asked({ digest: 'more' }))).toBe('approval_too_many');
    l.cancel(all[0]!.id, 'h1');
    expect(typeof l.open(asked({ digest: 'more' }))).toBe('object');
  });
});

describe('limits', () => {
  it('ten for a chat, ten for a job however many chats it starts, a hundred for the account', () => {
    const l = load();
    for (let i = 0; i < MAX_PER_JOB; i++) {
      opened(l, { chatId: `j${i}`, cardChatId: `j${i}`, digest: `j${i}`, job: 'job-1' });
    }
    expect(l.open(asked({ chatId: 'jx', cardChatId: 'jx', digest: 'jx', job: 'job-1' }))).toBe(
      'approval_too_many',
    );
    expect(
      typeof l.open(asked({ chatId: 'jy', cardChatId: 'jy', digest: 'jy', job: 'job-2' })),
    ).toBe('object');
    for (let i = 0; i < MAX_PER_ACCOUNT; i++) {
      const made = l.open(asked({ chatId: `a${i}`, cardChatId: `a${i}`, digest: `a${i}` }));
      if (typeof made === 'string') {
        expect(made).toBe('approval_too_many');
        return;
      }
    }
    throw new Error('the account limit never came');
  });
});

describe('lasting approvals', () => {
  const lasting = { lasts: true as const };
  it('stay good for every use in the turn, for the chat they are on, and go when the turn ends', () => {
    const l = load();
    const a = opened(l, lasting);
    l.answer(a.id, yes);
    expect(l.use(a.id, { ...a, chatId: 'sub' })).toMatchObject({ state: 'approved' });
    expect(l.use(a.id, a)).toMatchObject({ state: 'approved' });
    l.endLasting('c1', { keepOpen: true });
    expect(l.has(a.id)).toBe(false);
  });

  it('keep a question still open when the turn that asked ended', () => {
    const l = load();
    const a = opened(l, lasting);
    l.endLasting('c1', { keepOpen: true });
    expect(l.waiting(a.id)).toBeDefined();
    l.endLasting('c1', { keepOpen: false });
    expect(l.has(a.id)).toBe(false);
  });
});

describe('a chat that went away', () => {
  it('takes every approval on its card with it', () => {
    const l = load();
    const a = opened(l);
    const b = opened(l, { cardChatId: 'c2', chatId: 'c2' });
    l.forgetChat('c1');
    expect(l.has(a.id)).toBe(false);
    expect(l.has(b.id)).toBe(true);
  });
});

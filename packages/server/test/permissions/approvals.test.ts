import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cardOf } from '@patch/wire';
import {
  APPROVAL_LIFE_MS,
  Approvals,
  MAX_WAITING,
  MAX_WAITING_PER_CHAT,
  type Approval,
  type Asked,
} from '../../src/permissions/approvals.js';

let dir: string;
let now: number;
const logger = { error: vi.fn() };
const load = () => new Approvals(dir, () => now, logger);

const uses: Asked['uses'] = [{ action: 'chat.stop', subject: { chat: 'other' } }];
const asked = (over: Partial<Asked> = {}): Asked => ({
  hostId: 'h1',
  chatId: 'c1',
  cardChatId: 'c1',
  digest: 'd1',
  uses,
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
  now = 1_000_000;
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

  it.each([{ hostId: 'h2' }, { chatId: 'c2' }, { digest: 'd2' }])(
    'is no use to a request that differs in %j, and is not spent by it',
    (over) => {
      const l = load();
      const a = opened(l);
      l.answer(a.id, yes);
      expect(l.use(a.id, { ...asked(), ...over })).toBe('approval_not_given');
      expect(l.useGiven({ ...asked(), ...over })).toBeUndefined();
      expect(l.use(a.id, asked())).toMatchObject({ state: 'used' });
    },
  );

  it('waits as long as it takes to be answered, and counts for an hour from then', () => {
    const l = load();
    const a = opened(l);
    now += 5 * APPROVAL_LIFE_MS;
    expect(opened(load()).id).toBe(a.id);
    expect(l.answer(a.id, yes)).toBe(true);
    now += APPROVAL_LIFE_MS - 1;
    expect(load().useGiven(a)?.id).toBe(a.id);
    now += 1;
    expect(l.use(a.id, a)).toBe('approval_expired');
    expect(l.useGiven(a)).toBeUndefined();
  });

  it('is found by the identical request sent again after its asker had gone', () => {
    const l = load();
    const a = opened(l);
    expect(l.useGiven(asked())).toBeUndefined();
    l.answer(a.id, yes);
    expect(l.useGiven(asked())?.id).toBe(a.id);
    expect(l.useGiven(asked())).toBeUndefined();
  });

  it('is void once cancelled, given or not, by the computer that asked and no other', () => {
    const l = load();
    const waiting = opened(l);
    const given = opened(l, { digest: 'd2' });
    l.answer(given.id, yes);
    expect(l.cancel(waiting.id, 'h2')).toBe(false);
    expect(l.cancel(waiting.id, 'h1')).toBe(true);
    expect(l.cancel(given.id, 'h1')).toBe(true);
    expect(l.answer(waiting.id, yes)).toBe(false);
    expect(l.use(given.id, given)).toBe('approval_not_given');
    expect(l.useGiven(given)).toBeUndefined();
  });

  it('that ran cannot be cancelled into being asked for again', () => {
    const l = load();
    const a = opened(l);
    l.answer(a.id, yes);
    l.use(a.id, a);
    expect(l.cancel(a.id, 'h1')).toBe(false);
    expect(l.use(a.id, a)).toBe('approval_used');
  });
});

describe('one that lasts', () => {
  const lasting = { lasts: true } as const;

  it("is good for every such request of its chat and that chat's subagents until its hour ends", () => {
    const l = load();
    const a = opened(l, lasting);
    l.answer(a.id, yes);
    expect(l.use(a.id, a)).toMatchObject({ state: 'approved' });
    for (const chatId of ['c1', 'sub', 'c1']) {
      expect(l.useGiven(asked({ chatId }))?.id).toBe(a.id);
    }
    for (const over of [{ hostId: 'h2' }, { digest: 'd2' }, { chatId: 'c2', cardChatId: 'c2' }]) {
      expect(l.useGiven(asked(over))).toBeUndefined();
    }
    now += APPROVAL_LIFE_MS;
    expect(l.useGiven(asked())).toBeUndefined();
  });

  it('ends for its chat when told to, after a restart too, and takes nothing else with it', () => {
    const l = load();
    const a = opened(l, lasting);
    const other = opened(l, { ...lasting, cardChatId: 'c2', chatId: 'c2' });
    const once = opened(l, { digest: 'd2' });
    for (const { id } of [a, other, once]) l.answer(id, yes);
    const open = opened(l, { ...lasting, digest: 'd3' });
    l.endLasting('c1', { keepOpen: true });
    const after = load();
    expect(after.useGiven(a)).toBeUndefined();
    expect(after.useGiven(other)?.id).toBe(other.id);
    expect(after.useGiven(once)?.id).toBe(once.id);
    // One answered after the turn that asked is for the turn the answer starts.
    expect(opened(after, { ...lasting, digest: 'd3' }).id).toBe(open.id);
    after.endLasting('c1', { keepOpen: false });
    expect(opened(after, { ...lasting, digest: 'd3' }).id).not.toBe(open.id);
  });
});

describe('many', () => {
  it('share one card while the identical request waits, and only then', () => {
    const l = load();
    const a = opened(l);
    expect(opened(l).id).toBe(a.id);
    expect(opened(l, { chatId: 'sub', cardChatId: 'c1' }).id).not.toBe(a.id);
    l.answer(a.id, 'denied');
    expect(opened(l).id).not.toBe(a.id);
  });

  it('stop at ten waiting on a chat, its subagents counted with it, until one is answered', () => {
    const l = load();
    const all = Array.from({ length: MAX_WAITING_PER_CHAT }, (_, i) =>
      opened(l, { digest: `d${i}`, chatId: i % 2 ? 'sub' : 'c1' }),
    );
    expect(l.open(asked({ digest: 'more', chatId: 'sub2' }))).toBe('approval_too_many');
    expect(opened(l, { digest: 'd0' }).id).toBe(all[0]!.id);
    expect(opened(l, { cardChatId: 'c9', chatId: 'c9' })).toBeDefined();
    l.answer(all[0]!.id, 'denied');
    expect(opened(l, { digest: 'more' })).toBeDefined();
  });

  it('stop at a hundred waiting on the account', () => {
    const l = load();
    for (let i = 0; i < MAX_WAITING; i++) opened(l, { chatId: `c${i}`, cardChatId: `c${i}` });
    expect(l.open(asked({ chatId: 'x', cardChatId: 'x' }))).toBe('approval_too_many');
  });

  it('leave nothing behind once answered and their hour is over', () => {
    const l = load();
    for (let i = 0; i < 5; i++) l.answer(opened(l, { digest: `d${i}` }).id, 'denied');
    now += APPROVAL_LIFE_MS;
    opened(l, { digest: 'later' });
    expect(readdirSync(dir)).toHaveLength(1);
  });
});

describe('a restart', () => {
  it('keeps every answer, and every use', () => {
    const before = load();
    const [waiting, given, used] = ['d1', 'd2', 'd3'].map((digest) => opened(before, { digest }));
    before.answer(given!.id, yes);
    before.answer(used!.id, yes);
    before.use(used!.id, used!);

    const after = load();
    expect(opened(after, { digest: 'd1' }).id).toBe(waiting!.id);
    expect(after.answer(waiting!.id, yes)).toBe(true);
    expect(after.use(given!.id, given!)).toMatchObject({ approvedBy: 'phone' });
    expect(after.use(used!.id, used!)).toBe('approval_used');
  });

  it('counts an approval it cannot read as never given, and says so', () => {
    writeFileSync(join(dir, 'x.json'), '{"state":"approved"');
    expect(load().useGiven(asked())).toBeUndefined();
    expect(logger.error).toHaveBeenCalledOnce();
    expect(readdirSync(dir)).toEqual([]);
  });
});

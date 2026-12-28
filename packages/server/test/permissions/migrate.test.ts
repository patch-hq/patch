import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Allowances } from '../../src/permissions/allowances.js';
import { moveWebhookAccess } from '../../src/permissions/migrate.js';

describe('moving the webhook access list', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-migrate-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const file = () => join(dir, 'webhook-access.json');
  const allowances = () => new Allowances(join(dir, 'always-allowed.json'), { error: vi.fn() });
  /** Runs it over chats c1 and c2, and says which had their waiting subscriptions ended. */
  const move = (allowed = allowances()) => {
    const ended: string[] = [];
    moveWebhookAccess(dir, allowed, (running) =>
      ended.push(...['c1', 'c2'].filter((id) => !running(id))),
    );
    return ended;
  };

  it('allows each chat on the list webhooks, and ends what waited for the others', () => {
    writeFileSync(file(), '{"mode":"list","chatIds":["c1"]}');
    expect(move()).toEqual(['c2']);
    expect(allowances().list()).toEqual([{ chatId: 'c1', areas: ['webhooks'] }]);
    expect(existsSync(file())).toBe(false);
  });

  it('with no file, no chat was allowed: what waited is ended', () => {
    expect(move()).toEqual(['c1', 'c2']);
    expect(allowances().list()).toEqual([]);
  });

  it('any chat named none: nothing is allowed, and every subscription was running', () => {
    writeFileSync(file(), '{"mode":"any","chatIds":[]}');
    expect(move()).toEqual([]);
    expect(allowances().list()).toEqual([]);
    expect(existsSync(file())).toBe(false);
  });

  it('happens once: an allowance removed since stays removed', () => {
    writeFileSync(file(), '{"mode":"list","chatIds":["c1"]}');
    move();
    allowances().remove('c1', 'webhooks');
    writeFileSync(file(), '{"mode":"list","chatIds":["c1"]}');
    expect(move()).toEqual([]);
    expect(allowances().list()).toEqual([]);
  });

  it('a file it cannot read stops the start and is kept', () => {
    writeFileSync(file(), '{"mode":"some"}');
    expect(() => move()).toThrow();
    expect(existsSync(file())).toBe(true);
    expect(existsSync(join(dir, 'webhook-access-upgrade'))).toBe(false);
  });
});

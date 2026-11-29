// The screen store (spec/16 § Screens): which screen an action means, what it
// does to the pages, and that it survives a restart.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScreensRequestEvent } from '@patch/wire';
import { ScreenService, type ScreenInfo } from '../src/screens.js';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

describe('ScreenService', () => {
  let dir: string;
  let file: string;
  let known: ScreenInfo[];
  let online: Set<string>;
  let changed: string[];

  const make = (): ScreenService =>
    new ScreenService({
      logger,
      file,
      screens: () => known,
      isOnline: (id) => online.has(id),
      onChanged: (id) => changed.push(id),
    });

  const ask = (
    svc: ScreenService,
    req: Partial<ScreensRequestEvent> & Pick<ScreensRequestEvent, 'action'>,
  ) => svc.handle({ type: 'screens.request', requestId: 'r', ...req });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-screens-'));
    file = join(dir, 'screens.json');
    known = [{ id: 'k1', label: 'Kitchen' }];
    online = new Set(['k1']);
    changed = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('lists nothing set up as a refusal that says how to add one', () => {
    known = [];
    const out = ask(make(), { action: 'list' });
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/Add one in Settings/);
  });

  it('shows a page on the only screen, brings it to the front and tells the screen', () => {
    const svc = make();
    const out = ask(svc, { action: 'show', title: 'Carbonara', html: '<p>hi</p>' });
    expect(out.ok).toBe(true);
    const state = svc.state('k1');
    expect(state.pages).toHaveLength(1);
    expect(state.pages[0]).toMatchObject({
      title: 'Carbonara',
      html: '<p>hi</p>',
      fullscreen: false,
    });
    expect(state.focus).toBe(state.pages[0]!.id);
    expect(out.message).toContain(state.pages[0]!.id);
    expect(changed).toEqual(['k1']);
  });

  it('refuses a page with no title, no html, or too much html, and a ninth page', () => {
    const svc = make();
    expect(ask(svc, { action: 'show', html: 'x' }).message).toMatch(/title/);
    expect(ask(svc, { action: 'show', title: 'A', html: '  ' }).message).toMatch(/HTML/);
    expect(ask(svc, { action: 'show', title: 'A', html: 'x'.repeat(1_000_001) }).ok).toBe(false);
    for (let i = 0; i < 8; i++) {
      expect(ask(svc, { action: 'show', title: `P${i}`, html: 'x' }).ok).toBe(true);
    }
    expect(ask(svc, { action: 'show', title: 'P9', html: 'x' }).message).toMatch(
      /Remove one first/,
    );
  });

  it('needs a screen named when there are several, and says which', () => {
    known = [
      { id: 'k1', label: 'Kitchen' },
      { id: 'h1', label: 'Hall' },
    ];
    const svc = make();
    const unnamed = ask(svc, { action: 'show', title: 'A', html: 'x' });
    expect(unnamed.ok).toBe(false);
    expect(unnamed.message).toBe('Which screen? Kitchen, Hall.');
    expect(ask(svc, { action: 'show', screen: 'hall', title: 'A', html: 'x' }).ok).toBe(true);
    expect(svc.state('h1').pages).toHaveLength(1);
    expect(svc.state('k1').pages).toHaveLength(0);
    expect(ask(svc, { action: 'show', screen: 'Attic', title: 'A', html: 'x' }).message).toMatch(
      /No screen is called "Attic"/,
    );
  });

  it('updates a page by title or id, keeping the front page where it was', () => {
    const svc = make();
    ask(svc, { action: 'show', title: 'Carbonara', html: 'v1' });
    ask(svc, { action: 'show', title: 'Gravity', html: 'g' });
    const focus = svc.state('k1').focus;
    const out = ask(svc, { action: 'update', page: 'carbonara', html: 'v2', fullscreen: true });
    expect(out.ok).toBe(true);
    expect(svc.state('k1').pages[0]).toMatchObject({ html: 'v2', fullscreen: true });
    expect(svc.state('k1').focus).toBe(focus);
    expect(ask(svc, { action: 'update', page: 'Gravity' }).message).toMatch(/Say what to change/);
    expect(ask(svc, { action: 'update', page: 'nope', html: 'x' }).ok).toBe(false);
    // With two pages, no page named is ambiguous.
    expect(ask(svc, { action: 'update', html: 'x' }).message).toMatch(/Which page\?/);
  });

  it('removes a page; the last one leaves the screen on the clock and the front page moves back', () => {
    const svc = make();
    ask(svc, { action: 'show', title: 'A', html: 'a' });
    ask(svc, { action: 'show', title: 'B', html: 'b' });
    const [a, b] = svc.state('k1').pages;
    expect(svc.state('k1').focus).toBe(b!.id);
    expect(ask(svc, { action: 'remove', page: 'B' }).ok).toBe(true);
    expect(svc.state('k1').focus).toBe(a!.id);
    const last = ask(svc, { action: 'remove' });
    expect(last.message).toMatch(/shows the clock/);
    expect(svc.state('k1')).toEqual({ pages: [], focus: null });
    expect(ask(svc, { action: 'remove' }).message).toMatch(/Nothing is showing on Kitchen/);
  });

  it('says so when the screen is offline, and still keeps the page for when it returns', () => {
    online.clear();
    const svc = make();
    const out = ask(svc, { action: 'show', title: 'A', html: 'a' });
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/Kitchen is offline/);
    expect(svc.state('k1').pages).toHaveLength(1);
  });

  it('dismiss removes a page the screen closed, and reports an unknown one', () => {
    const svc = make();
    ask(svc, { action: 'show', title: 'A', html: 'a' });
    const id = svc.state('k1').pages[0]!.id;
    expect(svc.dismiss('k1', 'nope')).toBe(false);
    expect(svc.dismiss('k1', id)).toBe(true);
    expect(svc.state('k1').pages).toHaveLength(0);
  });

  it('survives a restart, forgets a revoked screen, and refuses to start on a corrupt file', () => {
    const svc = make();
    ask(svc, { action: 'show', title: 'A', html: 'a' });
    const again = make();
    expect(again.state('k1').pages).toHaveLength(1);
    expect(again.state('k1').focus).toBe(again.state('k1').pages[0]!.id);

    // A revoked screen's pages are dropped the next time the store is written.
    known = [{ id: 'h1', label: 'Hall' }];
    ask(again, { action: 'show', title: 'B', html: 'b' });
    known = [{ id: 'k1', label: 'Kitchen' }];
    expect(make().state('k1').pages).toHaveLength(0);

    writeFileSync(file, '{not json');
    expect(() => make()).toThrow();
  });
});

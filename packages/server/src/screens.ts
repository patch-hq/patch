// Screens (spec/16 § Screens). A screen is a display device that runs Patch's
// display page: it shows what Patch tells it to, and nothing else. Patch keeps
// the state, not the screen: what a screen shows survives the screen
// reloading, losing its network or the server restarting. The store is
// persisted atomically (temp file + rename); a file that exists but cannot be
// read stops the server loudly rather than silently blanking every screen.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Logger } from 'pino';
import {
  SCREEN_MAX_PAGES,
  SCREEN_PAGE_MAX_CHARS,
  ScreenPage,
  type ScreensRequestEvent,
} from '@patch/wire';

const StoreFile = z
  .object({
    screens: z.record(z.string(), z.object({ pages: z.array(ScreenPage) }).strict()),
  })
  .strict();

export interface ScreenInfo {
  id: string;
  label: string;
}

export interface ScreensDeps {
  logger: Logger;
  /** Where the pages are kept; absent keeps them in memory only (tests). */
  file?: string;
  /** The screens that are set up and not revoked. */
  screens: () => ScreenInfo[];
  /** Whether a screen is connected right now. */
  isOnline: (screenId: string) => boolean;
  /** Called after a screen's pages change. */
  onChanged: (screenId: string) => void;
}

export interface ScreenOutcome {
  ok: boolean;
  message: string;
}

/** What one screen is told to draw: its pages, and the one shown last. */
export interface ScreenState {
  pages: ScreenPage[];
  focus: string | null;
}

const refuse = (message: string): ScreenOutcome => ({ ok: false, message });
const done = (message: string): ScreenOutcome => ({ ok: true, message });

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export class ScreenService {
  private readonly pages = new Map<string, ScreenPage[]>();
  /** The page each screen was last told to bring to the front. */
  private readonly focus = new Map<string, string>();

  constructor(private readonly deps: ScreensDeps) {
    if (deps.file && existsSync(deps.file)) {
      // NO FALLBACK: a corrupt store throws here and the server will not start.
      const stored = StoreFile.parse(JSON.parse(readFileSync(deps.file, 'utf8')));
      for (const [id, s] of Object.entries(stored.screens)) {
        this.pages.set(id, s.pages);
        const last = s.pages[s.pages.length - 1];
        if (last) this.focus.set(id, last.id);
      }
    }
  }

  state(screenId: string): ScreenState {
    return {
      pages: (this.pages.get(screenId) ?? []).map((p) => ({ ...p })),
      focus: this.focus.get(screenId) ?? null,
    };
  }

  /** The user closed a page on the screen itself. */
  dismiss(screenId: string, pageId: string): boolean {
    const list = this.pages.get(screenId) ?? [];
    if (!list.some((p) => p.id === pageId)) return false;
    this.drop(screenId, pageId);
    this.changed(screenId);
    return true;
  }

  handle(req: ScreensRequestEvent): ScreenOutcome {
    switch (req.action) {
      case 'list':
        return this.list();
      case 'show':
        return this.show(req);
      case 'update':
        return this.update(req);
      case 'remove':
        return this.remove(req);
    }
  }

  private list(): ScreenOutcome {
    const screens = this.deps.screens();
    if (screens.length === 0) return refuse(NO_SCREENS);
    const lines = screens.map((s) => {
      const pages = this.pages.get(s.id) ?? [];
      const showing =
        pages.length === 0
          ? 'showing the clock'
          : `showing ${pages.map((p) => `"${p.title}" (${p.id})`).join(', ')}`;
      return `${s.label} (${s.id}), ${this.deps.isOnline(s.id) ? 'online' : 'offline'}, ${showing}`;
    });
    return done(`${lines.join('\n')}\nEvery screen takes full pages.`);
  }

  private show(req: ScreensRequestEvent): ScreenOutcome {
    const screen = this.pickScreen(req.screen ?? '');
    if (typeof screen === 'string') return refuse(screen);
    const title = (req.title ?? '').trim();
    if (title === '') return refuse('Give the page a title: it is the name on its tab.');
    if (title.length > 60) return refuse('The title is too long: 60 characters at most.');
    const html = req.html ?? '';
    if (html.trim() === '') return refuse('Give the page: the HTML to show.');
    if (html.length > SCREEN_PAGE_MAX_CHARS) {
      return refuse(`The page is too big: ${SCREEN_PAGE_MAX_CHARS} characters at most.`);
    }
    const list = this.pages.get(screen.id) ?? [];
    if (list.length >= SCREEN_MAX_PAGES) {
      return refuse(`${screen.label} already shows ${SCREEN_MAX_PAGES} pages. Remove one first.`);
    }
    const page: ScreenPage = {
      id: randomBytes(3).toString('hex'),
      title,
      html,
      fullscreen: req.fullscreen ?? false,
    };
    this.pages.set(screen.id, [...list, page]);
    this.focus.set(screen.id, page.id);
    this.changed(screen.id);
    return done(
      `Showing "${title}" on ${screen.label} (page ${page.id}).${this.offlineNote(screen)}`,
    );
  }

  private update(req: ScreensRequestEvent): ScreenOutcome {
    const found = this.pickPage(req);
    if (typeof found === 'string') return refuse(found);
    const { screen, page } = found;
    const title = req.title?.trim();
    if (title === undefined && req.html === undefined && req.fullscreen === undefined) {
      return refuse('Say what to change: the page, a new title, or full screen.');
    }
    if (title !== undefined && (title === '' || title.length > 60)) {
      return refuse('The title is 1 to 60 characters.');
    }
    if (req.html !== undefined) {
      if (req.html.trim() === '') return refuse('The page cannot be empty: remove it instead.');
      if (req.html.length > SCREEN_PAGE_MAX_CHARS) {
        return refuse(`The page is too big: ${SCREEN_PAGE_MAX_CHARS} characters at most.`);
      }
    }
    const next: ScreenPage = {
      ...page,
      ...(title !== undefined ? { title } : {}),
      ...(req.html !== undefined ? { html: req.html } : {}),
      ...(req.fullscreen !== undefined ? { fullscreen: req.fullscreen } : {}),
    };
    this.pages.set(
      screen.id,
      (this.pages.get(screen.id) ?? []).map((p) => (p.id === page.id ? next : p)),
    );
    this.changed(screen.id);
    return done(`Updated "${next.title}" on ${screen.label}.${this.offlineNote(screen)}`);
  }

  private remove(req: ScreensRequestEvent): ScreenOutcome {
    const found = this.pickPage(req);
    if (typeof found === 'string') return refuse(found);
    const { screen, page } = found;
    this.drop(screen.id, page.id);
    this.changed(screen.id);
    const left = this.pages.get(screen.id)?.length ?? 0;
    return done(
      `Removed "${page.title}" from ${screen.label}.${left === 0 ? ` ${screen.label} shows the clock.` : ''}${this.offlineNote(screen)}`,
    );
  }

  private offlineNote(screen: ScreenInfo): string {
    return this.deps.isOnline(screen.id)
      ? ''
      : ` ${screen.label} is offline; it will show this when it is back.`;
  }

  /** The screen a request names, or the only one; a sentence when it cannot tell. */
  private pickScreen(name: string): ScreenInfo | string {
    const screens = this.deps.screens();
    if (screens.length === 0) return NO_SCREENS;
    if (name.trim() === '') {
      if (screens.length === 1) return screens[0]!;
      return `Which screen? ${screens.map((s) => s.label).join(', ')}.`;
    }
    const hit = screens.filter((s) => s.id === name.trim() || same(s.label, name));
    if (hit.length === 1) return hit[0]!;
    if (hit.length > 1) {
      return `More than one screen is called "${name}": use its id (${hit.map((s) => s.id).join(', ')}).`;
    }
    return `No screen is called "${name}". Screens: ${screens.map((s) => s.label).join(', ')}.`;
  }

  /**
   * The page an update or removal means. With a page named and no screen, the
   * page is looked for on every screen; with neither, it is the only page on
   * the only screen.
   */
  private pickPage(req: ScreensRequestEvent): { screen: ScreenInfo; page: ScreenPage } | string {
    const want = (req.page ?? '').trim();
    const screens = this.deps.screens();
    if (screens.length === 0) return NO_SCREENS;
    let candidates: ScreenInfo[];
    if ((req.screen ?? '').trim() !== '') {
      const screen = this.pickScreen(req.screen!);
      if (typeof screen === 'string') return screen;
      candidates = [screen];
    } else if (want !== '') {
      candidates = screens;
    } else {
      const screen = this.pickScreen('');
      if (typeof screen === 'string') return screen;
      candidates = [screen];
    }
    const hits: Array<{ screen: ScreenInfo; page: ScreenPage }> = [];
    for (const screen of candidates) {
      for (const page of this.pages.get(screen.id) ?? []) {
        if (want === '' || page.id === want || same(page.title, want)) hits.push({ screen, page });
      }
    }
    if (hits.length === 1) return hits[0]!;
    if (hits.length === 0) {
      return want === ''
        ? `Nothing is showing on ${candidates[0]!.label}.`
        : `No page matches "${want}". Use patch_list_screens to see what is showing.`;
    }
    return `Which page? ${hits.map((h) => `"${h.page.title}" on ${h.screen.label} (${h.page.id})`).join(', ')}.`;
  }

  private drop(screenId: string, pageId: string): void {
    const rest = (this.pages.get(screenId) ?? []).filter((p) => p.id !== pageId);
    if (rest.length === 0) this.pages.delete(screenId);
    else this.pages.set(screenId, rest);
    if (this.focus.get(screenId) === pageId) {
      const last = rest[rest.length - 1];
      if (last) this.focus.set(screenId, last.id);
      else this.focus.delete(screenId);
    }
  }

  private changed(screenId: string): void {
    this.save();
    this.deps.onChanged(screenId);
  }

  private save(): void {
    const file = this.deps.file;
    if (!file) return;
    // Pages of a screen that has been revoked are not kept.
    const known = new Set(this.deps.screens().map((s) => s.id));
    const screens: Record<string, { pages: ScreenPage[] }> = {};
    for (const [id, pages] of this.pages) if (known.has(id)) screens[id] = { pages };
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify({ screens }), 'utf8');
    renameSync(tmp, file);
  }
}

const NO_SCREENS = 'No screens are set up. Add one in Settings.';

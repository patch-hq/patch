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
  CARD_DETAIL_MAX_CHARS,
  CARD_MAX,
  CARD_TEXT_MAX_CHARS,
  GlanceCard,
  SCREEN_MAX_PAGES,
  SCREEN_PAGE_MAX_CHARS,
  SCREEN_URL_MAX_CHARS,
  ScreenPage,
  type ScreensRequestEvent,
  spokenTime,
} from '@patch/wire';

const StoreFile = z
  .object({
    screens: z.record(z.string(), z.object({ pages: z.array(ScreenPage) }).strict()),
    cards: z.array(GlanceCard).default([]),
  })
  .strict();

/** What the user has ticked, picked or typed on each page, by page id. */
const StatesFile = z.record(z.string(), z.object({ json: z.string(), at: z.number() }).strict());
type PageStates = z.infer<typeof StatesFile>;

export interface ScreenInfo {
  id: string;
  label: string;
}

export interface ScreensDeps {
  logger: Logger;
  /** Where the pages are kept; absent keeps them in memory only (tests). */
  file?: string;
  /**
   * Where what pages save is kept: a file of its own, so the pages' file reads
   * the same on an older server. Absent keeps it in memory only.
   */
  statesFile?: string;
  /** The account's time zone, in which a card's expiry is told to an agent. Throws while none is set. */
  timeZone: () => string;
  /** The screens that are set up and not revoked. */
  screens: () => ScreenInfo[];
  /** Whether a screen is connected right now. */
  isOnline: (screenId: string) => boolean;
  /** Called after a screen's pages change. */
  onChanged: (screenId: string) => void;
  /** Called after the glance cards change (one shown, dismissed or expired). */
  onCardsChanged: () => void;
  /** Test seam: the clock. */
  now?: () => number;
}

export interface ScreenOutcome {
  ok: boolean;
  message: string;
}

/** What one screen is told to draw: its pages, and the one shown last. */
export interface ScreenState {
  pages: ScreenPage[];
  focus: string | null;
  cards: GlanceCard[];
  /** What the user has ticked, picked or typed on each page, by page id. */
  states: Record<string, string>;
}

const refuse = (message: string): ScreenOutcome => ({ ok: false, message });
const done = (message: string): ScreenOutcome => ({ ok: true, message });

const isHttps = (url: string): boolean => URL.canParse(url) && new URL(url).protocol === 'https:';

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export class ScreenService {
  private readonly pages = new Map<string, ScreenPage[]>();
  /** The page each screen was last told to bring to the front. */
  private readonly focus = new Map<string, string>();
  /** Glance cards, oldest first. They belong to the account; each may be aimed at some screens. */
  private cards: GlanceCard[] = [];
  private pageStates: PageStates = {};
  private expiry: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: ScreensDeps) {
    this.now = deps.now ?? Date.now;
    if (deps.file && existsSync(deps.file)) {
      // NO FALLBACK: a corrupt store throws here and the server will not start.
      const stored = StoreFile.parse(JSON.parse(readFileSync(deps.file, 'utf8')));
      for (const [id, s] of Object.entries(stored.screens)) {
        this.pages.set(id, s.pages);
        const last = s.pages[s.pages.length - 1];
        if (last) this.focus.set(id, last.id);
      }
      this.cards = stored.cards;
      this.dropExpired();
    }
    this.loadStates();
    this.arm();
  }

  close(): void {
    clearTimeout(this.expiry);
  }

  /** The glance cards held now (expired ones are already gone). */
  allCards(): GlanceCard[] {
    return this.cards.map((c) => ({ ...c }));
  }

  /** The cards one screen shows: those for every screen and those aimed at it. */
  cardsFor(screenId: string): GlanceCard[] {
    return this.cards
      .filter((c) => c.screens === undefined || c.screens.includes(screenId))
      .map((c) => ({ ...c }));
  }

  /** The user tapped a card, on a screen or in an app: gone everywhere. */
  dismissCard(cardId: string): boolean {
    if (!this.cards.some((c) => c.id === cardId)) return false;
    this.cards = this.cards.filter((c) => c.id !== cardId);
    this.cardsChanged();
    return true;
  }

  state(screenId: string): ScreenState {
    return {
      pages: (this.pages.get(screenId) ?? []).map((p) => ({ ...p })),
      focus: this.focus.get(screenId) ?? null,
      cards: this.cardsFor(screenId),
      states: Object.fromEntries(
        (this.pages.get(screenId) ?? []).flatMap((p) => {
          const saved = this.pageStates[p.id];
          return saved ? [[p.id, saved.json]] : [];
        }),
      ),
    };
  }

  /** A page saved what the user did on it. Not told back to the screen, which already has it. */
  saveState(screenId: string, pageId: string, json: string): boolean {
    if (!(this.pages.get(screenId) ?? []).some((p) => p.id === pageId)) return false;
    try {
      JSON.parse(json);
    } catch {
      return false;
    }
    this.pageStates[pageId] = { json, at: this.now() };
    this.writeStates();
    return true;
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
      case 'show_card':
        return this.showCard(req);
      case 'list_cards':
        return this.listCards();
      case 'dismiss_card':
        return this.removeCard(req);
      case 'tv_status':
      case 'tv_open':
      case 'tv_control':
      case 'tv_show':
      case 'tv_limits':
        // The TV's own tools: TvService answers these, not the screens.
        return refuse(`${req.action} is a TV action.`);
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
          : `showing ${pages.map((p) => `"${p.title}" (${p.id}${p.url === undefined ? '' : `, ${p.url}`})`).join(', ')}`;
      return `${s.label} (${s.id}), ${this.deps.isOnline(s.id) ? 'online' : 'offline'}, ${showing}`;
    });
    const saved = screens.flatMap((s) =>
      (this.pages.get(s.id) ?? []).flatMap((p) => {
        const st = this.pageStates[p.id];
        if (!st) return [];
        const at = spokenTime(st.at, this.now(), this.deps.timeZone());
        return `On "${p.title}" (${p.id}) the user has set, last at ${at}: ${st.json}`;
      }),
    );
    return done([...lines, 'Every screen takes full pages.', ...saved].join('\n'));
  }

  private show(req: ScreensRequestEvent): ScreenOutcome {
    const screen = this.pickScreen(req.screen ?? '');
    if (typeof screen === 'string') return refuse(screen);
    const title = (req.title ?? '').trim();
    if (title === '') return refuse('Give the page a title: it is the name on its tab.');
    if (title.length > 60) return refuse('The title is too long: 60 characters at most.');
    const html = req.html ?? '';
    if (req.url !== undefined) {
      if (html !== '') return refuse('Give the HTML or the address, not both.');
      if (!isHttps(req.url)) return refuse('The address must be a full https:// one.');
      if (req.url.length > SCREEN_URL_MAX_CHARS) return refuse('The address is too long.');
    } else if (html.trim() === '') return refuse('Give the page: its HTML, or an address.');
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
      ...(req.url !== undefined ? { url: req.url } : {}),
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
    // New HTML takes the place of a web app.
    const { url, ...rest } = page;
    const next: ScreenPage = {
      ...rest,
      ...(url !== undefined && req.html === undefined ? { url } : {}),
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

  private showCard(req: ScreensRequestEvent): ScreenOutcome {
    const text = (req.text ?? '').trim();
    if (text === '') return refuse('Give the card some text.');
    if (text.length > CARD_TEXT_MAX_CHARS) {
      return refuse(`The text is too long: ${CARD_TEXT_MAX_CHARS} characters at most.`);
    }
    const detail = (req.detail ?? '').trim();
    if (detail.length > CARD_DETAIL_MAX_CHARS) {
      return refuse(`The detail is too long: ${CARD_DETAIL_MAX_CHARS} characters at most.`);
    }
    if (req.until !== undefined && req.until <= this.now()) {
      return refuse('That time has already passed.');
    }
    const ids: string[] = [];
    for (const name of req.screens ?? []) {
      const screen = this.pickScreen(name);
      if (typeof screen === 'string') return refuse(screen);
      ids.push(screen.id);
    }
    if (this.cards.length >= CARD_MAX) {
      return refuse(`${CARD_MAX} cards are already showing. Dismiss one first.`);
    }
    const card: GlanceCard = {
      id: randomBytes(3).toString('hex'),
      text,
      ...(detail !== '' ? { detail } : {}),
      ...(req.until !== undefined ? { until: req.until } : {}),
      ...(ids.length > 0 ? { screens: [...new Set(ids)] } : {}),
    };
    this.cards = [...this.cards, card];
    this.cardsChanged();
    return done(`Showing the card "${text}" (card ${card.id}) ${this.where(card)}.`);
  }

  private listCards(): ScreenOutcome {
    if (this.cards.length === 0) return done('No cards are showing.');
    return done(
      this.cards
        .map((c) => {
          const until =
            c.until !== undefined
              ? `, until ${spokenTime(c.until, this.now(), this.deps.timeZone())}`
              : '';
          return `"${c.text}" (${c.id}), ${this.where(c)}${until}`;
        })
        .join('\n'),
    );
  }

  private removeCard(req: ScreensRequestEvent): ScreenOutcome {
    const want = (req.card ?? '').trim();
    const hits = this.cards.filter((c) => want === '' || c.id === want || same(c.text, want));
    if (hits.length === 0) {
      return refuse(want === '' ? 'No cards are showing.' : `No card matches "${want}".`);
    }
    if (hits.length > 1) {
      return refuse(`Which card? ${hits.map((c) => `"${c.text}" (${c.id})`).join(', ')}.`);
    }
    const card = hits[0]!;
    this.dismissCard(card.id);
    return done(`Dismissed "${card.text}" everywhere.`);
  }

  /** "on every screen" or "on Kitchen, Hall". */
  private where(card: GlanceCard): string {
    if (card.screens === undefined) return 'on every screen';
    const labels = this.deps.screens().filter((s) => card.screens!.includes(s.id));
    return `on ${labels.map((s) => s.label).join(', ')}`;
  }

  private dropExpired(): boolean {
    const now = this.now();
    const live = this.cards.filter((c) => c.until === undefined || c.until > now);
    if (live.length === this.cards.length) return false;
    this.cards = live;
    return true;
  }

  /** Wake at the next expiry (re-armed in slices: setTimeout is capped near 24.8 days). */
  private arm(): void {
    clearTimeout(this.expiry);
    const next = Math.min(...this.cards.map((c) => c.until ?? Infinity));
    if (next === Infinity) return;
    const wait = Math.min(Math.max(0, next - this.now()), 2 ** 31 - 1);
    this.expiry = setTimeout(() => {
      if (this.dropExpired()) this.cardsChanged();
      else this.arm();
    }, wait);
    this.expiry.unref();
  }

  private cardsChanged(): void {
    this.arm();
    this.save();
    this.deps.onCardsChanged();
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
    if (this.pageStates[pageId]) {
      delete this.pageStates[pageId];
      this.writeStates();
    }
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
    writeAtomic(file, JSON.stringify({ screens, cards: this.cards }));
  }

  /** Ticks on a page are not worth the server: an unreadable file is logged and starts empty. */
  private loadStates(): void {
    const file = this.deps.statesFile;
    if (!file || !existsSync(file)) return;
    try {
      this.pageStates = StatesFile.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch (err) {
      this.deps.logger.error({ err, file }, 'screens: what pages saved could not be read; dropped');
    }
  }

  private writeStates(): void {
    if (this.deps.statesFile) writeAtomic(this.deps.statesFile, JSON.stringify(this.pageStates));
  }
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

const NO_SCREENS = 'No screens are set up. Add one in Settings.';

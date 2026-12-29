// The TV (spec/16 § TV). A TV is a device of kind `tv` and is also a screen:
// what an agent shows on it is one of the Screens tools' pages. This service
// holds what is only the TV's: its bedtime, the PIN that unlocks it, and the
// night the PIN was last entered; and it sends the TV its commands and waits
// for the answer.
//
// The TV keeps its own bedtime (standby at the start, a lock if it is woken),
// so it holds even with no network. Patch obeys the same lock: during bedtime
// it will not open an app, play or wake the TV unless the PIN was entered on
// the TV that night, and says why. The store is written atomically; a file
// that exists but cannot be read stops the server rather than dropping the PIN.

import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Logger } from 'pino';
import {
  bedtimeState,
  DEFAULT_BEDTIME_END,
  DEFAULT_BEDTIME_START,
  type ScreensRequestEvent,
} from '@patch/wire';
import type { DeviceTvCommandFrame, DeviceTvConfigFrame } from '@patch/wire/device-control';
import type { ScreenInfo, ScreenOutcome, ScreenService } from './screens.js';

const PIN_ITERATIONS = 100_000;
const PIN_BYTES = 32;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const TV_COMMAND_TIMEOUT_MS = 15_000;

const StoreFile = z
  .object({
    bedtimeStart: z.string().regex(TIME),
    /** Null: `DEFAULT_BEDTIME_END`. */
    bedtimeEnd: z.string().regex(TIME).nullable(),
    pin: z.object({ salt: z.string(), hash: z.string() }).strict().nullable(),
    unlockedNight: z.string().nullable(),
  })
  .strict();
type Store = z.infer<typeof StoreFile>;

/** The PIN's salted hash, as the TV checks it: PBKDF2-HMAC-SHA256, the salt's text as the salt, hex out. */
export function hashPin(pin: string, salt: string): string {
  return pbkdf2Sync(pin, salt, PIN_ITERATIONS, PIN_BYTES, 'sha256').toString('hex');
}

export interface TvDeps {
  logger: Logger;
  file?: string;
  /** The account's time zone; throws while none is set. */
  timeZone: () => string;
  tvs: () => ScreenInfo[];
  isOnline: (tvId: string) => boolean;
  /** Send a frame to a TV that is connected; false when it is not. */
  send: (tvId: string, frame: DeviceTvCommandFrame | DeviceTvConfigFrame) => boolean;
  screens: ScreenService;
  now?: () => number;
}

const refuse = (message: string): ScreenOutcome => ({ ok: false, message });
const done = (message: string): ScreenOutcome => ({ ok: true, message });
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class TvService {
  private store: Store = {
    bedtimeStart: DEFAULT_BEDTIME_START,
    bedtimeEnd: null,
    pin: null,
    unlockedNight: null,
  };
  private readonly waiting = new Map<string, (r: { ok: boolean; message: string }) => void>();
  private readonly now: () => number;

  constructor(private readonly deps: TvDeps) {
    this.now = deps.now ?? Date.now;
    if (deps.file && existsSync(deps.file)) {
      // NO FALLBACK: a corrupt store throws and the server will not start.
      this.store = StoreFile.parse(JSON.parse(readFileSync(deps.file, 'utf8')));
    }
  }

  bedtime(): { start: string; end: string; endIsDefault: boolean } {
    return {
      start: this.store.bedtimeStart,
      end: this.store.bedtimeEnd ?? DEFAULT_BEDTIME_END,
      endIsDefault: this.store.bedtimeEnd === null,
    };
  }

  pinIsSet(): boolean {
    return this.store.pin !== null;
  }

  /** What every TV is told it must keep: sent when it connects and whenever any of this changes. */
  configFrame(): DeviceTvConfigFrame {
    const b = this.bedtime();
    return {
      type: 'tv_config',
      bedtimeStart: b.start,
      bedtimeEnd: b.end,
      timeZone: this.deps.timeZone(),
      pin: this.store.pin,
      unlockedNight: this.store.unlockedNight,
      now: this.now(),
    };
  }

  /** Tell every connected TV the config as it now stands. */
  syncConfig(): void {
    if (this.deps.tvs().length === 0) return;
    const frame = this.configFrame();
    for (const tv of this.deps.tvs()) this.deps.send(tv.id, frame);
  }

  /**
   * Change the bedtime. `end` null puts it back to the default end. The PIN is what lifts the lock, so while
   * it is up only a `person` in the app may move the bedtime from under it.
   */
  setBedtime(start: string, end: string | null, { person }: { person: boolean }): void {
    if (!TIME.test(start) || (end !== null && !TIME.test(end))) {
      throw new Error('A bedtime is a time like 22:00.');
    }
    if (start === (end ?? DEFAULT_BEDTIME_END)) {
      throw new Error('Bedtime cannot start and end at the same time.');
    }
    const locked = person ? null : this.lockedReason();
    if (locked) throw new Error(locked);
    this.store = { ...this.store, bedtimeStart: start, bedtimeEnd: end };
    this.save();
    this.syncConfig();
  }

  setPin(pin: string): void {
    if (!/^\d{4,8}$/.test(pin)) throw new Error('The PIN is 4 to 8 digits.');
    const salt = randomBytes(16).toString('hex');
    this.store = { ...this.store, pin: { salt, hash: hashPin(pin, salt) } };
    this.save();
    this.syncConfig();
  }

  /** The PIN was entered on the TV, which is good for that night alone: a TV cannot open one to come. */
  unlocked(night: string): void {
    const tonight = bedtimeState(this.now(), this.deps.timeZone(), this.bedtime()).night;
    if (night !== tonight) {
      this.deps.logger.warn({ night, tonight }, 'tv: an unlock for another night was not kept');
      return;
    }
    this.store = { ...this.store, unlockedNight: night };
    this.save();
    this.syncConfig();
  }

  /** A TV's answer to a command. */
  result(requestId: string, r: { ok: boolean; message: string }): boolean {
    const w = this.waiting.get(requestId);
    if (!w) return false;
    this.waiting.delete(requestId);
    // Only the answer: the frame's own `type` must not reach the reply to the host.
    w({ ok: r.ok, message: r.message });
    return true;
  }

  /** The reason Patch will not act on the TV now, or null when it may. */
  lockedReason(): string | null {
    const b = this.bedtime();
    const s = bedtimeState(this.now(), this.deps.timeZone(), b);
    if (!s.active || this.store.unlockedNight === s.night) return null;
    return `It is bedtime on the TV (${b.start} to ${b.end}), and the PIN has not been entered on the TV tonight, so I will not do that. Someone has to enter the PIN on the TV first.`;
  }

  async handle(req: ScreensRequestEvent): Promise<ScreenOutcome> {
    try {
      switch (req.action) {
        case 'tv_limits':
          return this.limits(req);
        case 'tv_show':
          return this.show(req);
        case 'tv_status':
          return await this.status(req);
        case 'tv_open':
          return await this.open(req);
        case 'tv_control':
          return await this.control(req);
        default:
          return refuse(`${req.action} is not a TV action.`);
      }
    } catch (err) {
      return refuse(err instanceof Error ? err.message : String(err));
    }
  }

  private pick(name: string | undefined): ScreenInfo | string {
    const tvs = this.deps.tvs();
    if (tvs.length === 0) return 'No TV is set up. Add one in Settings → Devices → TV.';
    const want = (name ?? '').trim();
    if (want === '') {
      return tvs.length === 1 ? tvs[0]! : `Which TV? ${tvs.map((t) => t.label).join(', ')}.`;
    }
    const hit = tvs.filter((t) => t.id === want || same(t.label, want));
    if (hit.length === 1) return hit[0]!;
    return `No TV is called "${want}". TVs: ${tvs.map((t) => t.label).join(', ')}.`;
  }

  private limits(req: ScreensRequestEvent): ScreenOutcome {
    if (req.bedtimeStart !== undefined || req.bedtimeEnd !== undefined) {
      const cur = this.bedtime();
      this.setBedtime(req.bedtimeStart ?? cur.start, req.bedtimeEnd ?? this.store.bedtimeEnd, {
        person: false,
      });
    }
    const b = this.bedtime();
    const pin = this.pinIsSet()
      ? ''
      : ' No PIN is set yet: set one in Settings, or the lock cannot be opened.';
    return done(
      `Bedtime is ${b.start} to ${b.end}${b.endIsDefault ? ' (the default)' : ''}. At bedtime the TV goes to standby, and waking it asks for the PIN.${pin}`,
    );
  }

  private async show(req: ScreensRequestEvent): Promise<ScreenOutcome> {
    const tv = this.pick(req.screen);
    if (typeof tv === 'string') return refuse(tv);
    const html =
      req.html ??
      (req.note !== undefined && req.note.trim() !== ''
        ? `<body style="margin:0;display:grid;place-items:center;height:100vh;background:#111;color:#fff;font:600 64px system-ui;text-align:center;padding:48px">${escapeHtml(req.note)}</body>`
        : undefined);
    if (html === undefined) return refuse('Give the note, or a page as html.');
    return this.deps.screens.handle({
      ...req,
      action: 'show',
      screen: tv.id,
      title: req.title ?? 'Note',
      html,
      fullscreen: req.fullscreen ?? true,
    });
  }

  private async status(req: ScreensRequestEvent): Promise<ScreenOutcome> {
    const tv = this.pick(req.screen);
    if (typeof tv === 'string') return refuse(tv);
    const r = await this.ask(tv, { action: 'status' });
    if (!r.ok) return r;
    const b = this.bedtime();
    const locked = this.lockedReason();
    return done(
      `${r.message} Bedtime ${b.start} to ${b.end}${locked ? ', and the TV is locked until the PIN is entered on it' : ''}.`,
    );
  }

  private async open(req: ScreensRequestEvent): Promise<ScreenOutcome> {
    const target = (req.target ?? '').trim();
    if (target === '') return refuse('Say which app to open, or give a link.');
    const tv = this.pick(req.screen);
    if (typeof tv === 'string') return refuse(tv);
    const locked = this.lockedReason();
    if (locked) return refuse(locked);
    return this.ask(tv, { action: 'open', target });
  }

  private async control(req: ScreensRequestEvent): Promise<ScreenOutcome> {
    if (req.command === undefined)
      return refuse('Say what to do: play, pause, seek, volume, standby or wake.');
    const tv = this.pick(req.screen);
    if (typeof tv === 'string') return refuse(tv);
    if (req.command === 'play' || req.command === 'wake') {
      const locked = this.lockedReason();
      if (locked) return refuse(locked);
    }
    if ((req.command === 'seek' || req.command === 'volume') && req.value === undefined) {
      return refuse(`${req.command} needs a value.`);
    }
    return this.ask(tv, {
      action: 'control',
      command: req.command,
      ...(req.value !== undefined ? { value: req.value } : {}),
    });
  }

  private ask(
    tv: ScreenInfo,
    body: Omit<DeviceTvCommandFrame, 'type' | 'requestId'>,
  ): Promise<ScreenOutcome> {
    if (!this.deps.isOnline(tv.id)) {
      return Promise.resolve(
        refuse(`${tv.label} is offline (off the network, or the Patch TV app is not running).`),
      );
    }
    const requestId = randomBytes(6).toString('hex');
    return new Promise<ScreenOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        resolve(
          refuse(`${tv.label} did not answer within ${TV_COMMAND_TIMEOUT_MS / 1000} seconds.`),
        );
      }, TV_COMMAND_TIMEOUT_MS);
      timer.unref();
      this.waiting.set(requestId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      if (!this.deps.send(tv.id, { type: 'tv_command', requestId, ...body })) {
        this.waiting.delete(requestId);
        clearTimeout(timer);
        resolve(refuse(`${tv.label} is offline.`));
      }
    });
  }

  private save(): void {
    if (!this.deps.file) return;
    mkdirSync(dirname(this.deps.file), { recursive: true });
    const tmp = `${this.deps.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.store), 'utf8');
    renameSync(tmp, this.deps.file);
  }
}

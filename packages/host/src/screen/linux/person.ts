// Telling a person's input from the agent's on Linux (spec/02 § Screen control — Telling a person
// from the agent). The system only says when input last happened, whoever made it, so the driver
// compares that with its own last event, and with the moment it was last satisfied the person was
// still: anything later is a person's. It also owns the stillness the session waits on before the
// agent has control, since only the driver can see the input clock.

import type { InputGuard, PersonAction, ScreenBanner } from '../driver.js';

/** The person must have been this still for the agent to have control. */
const STILL_MS = 1_000;
/** Still in use this long after being asked to be still: the person keeps control. */
const STILL_LIMIT_MS = 5_000;
const STILL_POLL_MS = 100;
/** Input times are never late, so this only covers rounding between our event and its reading. */
const SLACK_MS = 5;

export interface PersonWatchDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** When input of any kind last happened (ms epoch); undefined when the system cannot say. */
  lastInputAt: () => Promise<number | undefined>;
}

export class PersonWatch {
  private listener: ((action: PersonAction) => void) | undefined;
  /** Reporting input to the listener: the agent's banner is up. */
  private watching = false;
  /** Bumped by every `show`, so a stillness wait that was replaced gives up quietly. */
  private shows = 0;
  private ownEnd = 0;
  private stillAt = 0;
  private personAt: number | undefined;

  constructor(private readonly deps: PersonWatchDeps) {}

  onPerson(listener: (action: PersonAction) => void): void {
    this.listener = listener;
  }

  /** Whether an input reading is a person's, and if so remembers it. */
  private isPerson(at: number): boolean {
    if (at <= Math.max(this.ownEnd, this.stillAt) + SLACK_MS) return false;
    this.personAt = Math.max(this.personAt ?? 0, at);
    return true;
  }

  /** When a person last used the computer, never counting the driver's own events. */
  async personLastSeenAt(): Promise<number | undefined> {
    const at = await this.deps.lastInputAt();
    if (at !== undefined) this.isPerson(at);
    return this.personAt;
  }

  /** Report a person's input since the agent last had the computer to itself; call before each post and each call. */
  async check(): Promise<void> {
    if (!this.watching) return;
    const at = await this.deps.lastInputAt();
    if (at === undefined || !this.watching || !this.isPerson(at)) return;
    this.watching = false;
    this.listener?.('input');
  }

  /** Marks every event posted through `guard` as the driver's own, and checks for a person before each. */
  guard(guard: InputGuard): InputGuard {
    const own = async <T>(post: () => Promise<T>): Promise<T> => {
      try {
        return await post();
      } finally {
        this.ownEnd = this.deps.now();
      }
    };
    return {
      patch: guard.patch,
      step: async () => {
        await this.check();
        await guard.step();
      },
      input: async (post) => {
        await this.check();
        return guard.input(() => own(post));
      },
      release: (post) => guard.release(() => own(post)),
    };
  }

  /** There is no banner here; showing the agent's only waits for the person to be still. */
  async show(banner: ScreenBanner | null): Promise<void> {
    const show = ++this.shows;
    this.watching = false;
    if (banner?.driver !== 'agent') return;
    const began = this.deps.now();
    let at: number | undefined;
    for (;;) {
      at = await this.deps.lastInputAt();
      if (show !== this.shows) return;
      const now = this.deps.now();
      if (at === undefined || now - at >= STILL_MS) break;
      if (now - began >= STILL_LIMIT_MS) {
        if (this.isPerson(at)) {
          this.listener?.('input');
          return;
        }
        break;
      }
      await this.deps.sleep(STILL_POLL_MS);
      if (show !== this.shows) return;
    }
    if (at !== undefined) this.isPerson(at);
    this.stillAt = this.deps.now();
    this.watching = true;
  }
}

// When a person last used a Linux computer (spec/02 § Screen control — Telling a person from the
// agent). The system only says when input last happened, whoever made it, so the driver compares
// that with its own last event: anything later is a person's. It also owns the short wait for
// stillness before the agent has control, since only the driver can see the input clock.

import type { InputGuard, ScreenBanner } from '../driver.js';

/** The person should have been this still for the agent to have control. */
const STILL_MS = 1_000;
/** Still in use this long after being asked to be still: the agent goes ahead. */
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
  /** Bumped by every `show`, so a stillness wait that was replaced gives up quietly. */
  private shows = 0;
  /** The agent's session is open: a person's input is noted before each of ours. */
  private noting = false;
  private ownEnd = 0;
  private personAt: number | undefined;

  constructor(private readonly deps: PersonWatchDeps) {}

  /** When a person last used the computer, never counting the driver's own events. */
  async personLastSeenAt(): Promise<number | undefined> {
    const at = await this.deps.lastInputAt();
    if (at !== undefined && at > this.ownEnd + SLACK_MS) {
      this.personAt = Math.max(this.personAt ?? 0, at);
    }
    return this.personAt;
  }

  /** Marks every event posted through `guard` as the driver's own, noting a person's before ours hides it. */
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
      step: () => guard.step(),
      input: async (post) => {
        if (this.noting) await this.personLastSeenAt();
        return guard.input(() => own(post));
      },
      release: (post) => guard.release(() => own(post)),
    };
  }

  /** There is no banner here; showing the agent's only waits a moment for the person to be still. */
  async show(banner: ScreenBanner | null): Promise<void> {
    const show = ++this.shows;
    this.noting = banner?.driver === 'agent';
    if (!this.noting) return;
    const until = this.deps.now() + STILL_LIMIT_MS;
    while (this.deps.now() < until) {
      const at = await this.deps.lastInputAt();
      if (at === undefined || this.deps.now() - at >= STILL_MS) return;
      await this.deps.sleep(STILL_POLL_MS);
      if (show !== this.shows) return;
    }
  }
}

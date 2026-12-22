// The runners that are waiting, and the one listener that tells them an owner's answer may have changed.

import type { Availability } from '../../availability/index.js';
import type { TrackRunner } from './trackRunner.js';

export class Runners {
  private readonly waiting = new Set<TrackRunner>();
  private readonly off: () => void;
  private gate: { promise: Promise<void>; open: () => void } | undefined;

  constructor(availability: Pick<Availability, 'onChange'>) {
    this.off = availability.onChange(() => this.kickAll());
  }

  /** Until `open`, no turn is started: start-up is still reconciling what the last host left. */
  hold(): void {
    let open!: () => void;
    this.gate = { promise: new Promise<void>((resolve) => (open = resolve)), open };
  }

  open(): void {
    this.gate?.open();
    this.gate = undefined;
  }

  ready(): Promise<void> | undefined {
    return this.gate?.promise;
  }

  watch(runner: TrackRunner, on: boolean): void {
    if (on) this.waiting.add(runner);
    else this.waiting.delete(runner);
  }

  /** Every waiting turn asks Q1 afresh. */
  kickAll(): void {
    for (const runner of [...this.waiting]) runner.kick();
  }

  /** The chat's waiting turns ask Q1 afresh: its model, account or folder changed. */
  kickChat(chatId: string): void {
    for (const runner of [...this.waiting]) if (runner.chatId === chatId) runner.kick();
  }

  dispose(): void {
    this.off();
    this.waiting.clear();
  }
}

// Whether this host can run a turn at all: awake, and the chat's folder readable.

import { existsSync, statSync } from 'node:fs';
import type { DarkWake } from '../darkWake.js';
import type { RunAnswer } from './types.js';

/** macOS has no event for leaving a dark wake. */
const WAKE_POLL_MS = 15_000;

export interface HostStateOptions {
  darkWake: DarkWake;
  /** What is wrong with reading the folder (macOS permission), or null. */
  folderAdvice: (folder: string) => Promise<string | null>;
}

export class HostAvailability {
  readonly #listeners = new Set<() => void>();
  #poll: ReturnType<typeof setTimeout> | undefined;
  #darkSince: number | undefined;

  constructor(private readonly o: HostStateOptions) {}

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Q1 for the host: a wait or a never, or undefined when nothing here stops the turn. */
  async answer(folder: string): Promise<RunAnswer | undefined> {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      return {
        kind: 'never',
        error: { code: 'folder_missing', message: `chat folder no longer exists: ${folder}` },
      };
    }
    const advice = await this.o.folderAdvice(folder);
    if (advice !== null) return { kind: 'never', error: { code: 'sdk_error', message: advice } };
    if (await this.o.darkWake.isFullyAwake()) {
      this.#darkSince = undefined;
      return undefined;
    }
    this.#darkSince ??= Date.now();
    this.#pollUntilAwake();
    return { kind: 'wait', reason: { kind: 'darkWake', since: this.#darkSince } };
  }

  /** One poll for the whole host, however many chats were told to wait. */
  #pollUntilAwake(): void {
    if (this.#poll !== undefined) return;
    this.#poll = setTimeout(() => {
      this.#poll = undefined;
      void this.o.darkWake.isFullyAwake().then((awake) => {
        if (!awake) return this.#pollUntilAwake();
        for (const l of [...this.#listeners]) l();
      });
    }, WAKE_POLL_MS);
    this.#poll.unref();
  }

  close(): void {
    clearTimeout(this.#poll);
    this.#poll = undefined;
  }
}

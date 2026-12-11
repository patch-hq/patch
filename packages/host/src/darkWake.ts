// Whether the host is properly awake. The sleep guard keeps a Mac awake while it
// can, but a closed lid on battery sleeps regardless, and the Mac then spends
// the night in short maintenance wakes ("dark wakes") with no display. Work
// started in one dies when the Mac drops back to sleep, so a turn waits for a
// full wake before it calls the model.
//
// macOS says which wake it is in: `pmset -g systemstate` lists the system's
// current capabilities, and Graphics is present only in a full wake.
//
// One dark wake does not end: a Mac on mains power with a PreventSystemSleep
// assertion held (caffeinate -s, or a closed-lid Mac kept up for remote use)
// stays in it indefinitely, because macOS honours that assertion on AC. A turn
// started there is not cut short by sleep, so it counts as awake. On battery
// the assertion is ignored and the dark wake still holds turns.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Logger } from 'pino';

const run = promisify(execFile);

async function pmset(arg: string): Promise<string> {
  return (await run('/usr/bin/pmset', ['-g', arg], { encoding: 'utf8', timeout: 5_000 })).stdout;
}

export interface DarkWake {
  /**
   * Whether a turn can run without the host sleeping under it: a full wake, or
   * a dark wake pinned on mains power by a PreventSystemSleep assertion.
   * Always true off macOS.
   */
  isFullyAwake(): Promise<boolean>;
}

export interface DarkWakeOptions {
  logger: Logger;
  platform?: NodeJS.Platform;
  /** The output of `pmset -g systemstate`. */
  readSystemState?: () => Promise<string>;
  /** The output of `pmset -g assertions` followed by `pmset -g ps`. */
  readSleepHold?: () => Promise<string>;
}

const CAPABILITIES = /Current System Capabilities are:(.*)/;
const SYSTEM_SLEEP_HELD = /^\s*PreventSystemSleep\s+1\s*$/m;
const ON_AC = /Now drawing from 'AC Power'/;

export function createDarkWake(opts: DarkWakeOptions): DarkWake {
  const platform = opts.platform ?? process.platform;
  const readSystemState = opts.readSystemState ?? (() => pmset('systemstate'));
  const readSleepHold =
    opts.readSleepHold ?? (async () => (await pmset('assertions')) + (await pmset('ps')));

  const isFullyAwake = async (): Promise<boolean> => {
    if (platform !== 'darwin') return true;
    let out: string;
    try {
      out = await readSystemState();
    } catch (err) {
      opts.logger.error(
        { err },
        'dark wake: pmset -g systemstate failed — running the turn without knowing the wake state',
      );
      return true;
    }
    const caps = CAPABILITIES.exec(out)?.[1];
    if (caps === undefined) {
      opts.logger.error(
        { out },
        'dark wake: pmset -g systemstate gave no capabilities — running the turn without knowing the wake state',
      );
      return true;
    }
    if (/\bGraphics\b/.test(caps)) return true;
    let hold: string;
    try {
      hold = await readSleepHold();
    } catch (err) {
      opts.logger.error(
        { err },
        'dark wake: pmset -g assertions/ps failed — treating the dark wake as one that will end',
      );
      return false;
    }
    return ON_AC.test(hold) && SYSTEM_SLEEP_HELD.test(hold);
  };

  return { isFullyAwake };
}

// The Patch app's browser, when the app is installed on this host (spec/02 §
// Browser — In the Patch app). The app writes `~/.patch/agent-browser.json`
// (mode 600): where its DevTools endpoint is while it runs, or why it has
// none. The host's agent browser then lives in the app — real tabs a large view
// shows as themselves — instead of in a Chromium of its own. Any process of this user can write that
// file, so nothing in it is ever run: macOS finds the app by its bundle id.
//
// NO FALLBACK: once the app is installed, an app that will not start fails the
// browser call saying so; it never quietly reverts to a separate Chromium.

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PATCH_APP_ID } from '@patch/wire';
import type { Logger } from 'pino';
import { AppBrowserUnavailableError, type AppBrowserLink } from './browser.js';

/** How long the app has to start and open its browser. */
const START_WAIT_MS = 30_000;

interface EndpointFile {
  endpoint?: string;
  pid?: number;
  problem?: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists, it is just not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Start the app in the background: the agent wants a browser, not the user's attention. */
async function openPatchApp(): Promise<void> {
  // The Linux app is an AppImage, which the system has no record of.
  if (process.platform !== 'darwin') throw new Error('only a Mac can find it by itself');
  await promisify(execFile)('/usr/bin/open', ['-g', '-j', '-b', PATCH_APP_ID]);
}

/**
 * The link to the app's browser. `present()` is false while the app has never
 * run on this host, and the host keeps its own Chromium.
 */
export function appBrowserLink(opts: {
  home: string;
  logger: Logger;
  openApp?: () => Promise<void>;
  now?: () => number;
}): AppBrowserLink {
  const file = join(opts.home, '.patch', 'agent-browser.json');
  const openApp = opts.openApp ?? openPatchApp;
  const now = opts.now ?? Date.now;
  const read = (): EndpointFile => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as EndpointFile;
    } catch (err) {
      opts.logger.warn({ err, file }, 'app browser: could not read the endpoint file');
      return {};
    }
  };
  const running = (): string | undefined => {
    const { endpoint, pid, problem } = read();
    if (pid === undefined || !alive(pid)) return undefined;
    if (problem) throw new AppBrowserUnavailableError(`that app could not start: ${problem}`);
    return endpoint;
  };
  return {
    present: () => existsSync(file),
    async endpoint(): Promise<string> {
      const ready = running();
      if (ready) return ready;
      opts.logger.info('app browser: starting the Patch app');
      try {
        await openApp();
      } catch (err) {
        opts.logger.error({ err }, 'app browser: could not start the Patch app');
        throw new AppBrowserUnavailableError(
          `the Patch app is not running and could not be started (${(err as Error).message.trim()}). Open the Patch app.`,
        );
      }
      const until = now() + START_WAIT_MS;
      while (now() < until) {
        await new Promise((r) => setTimeout(r, 250));
        const found = running();
        if (found) return found;
      }
      throw new AppBrowserUnavailableError(
        `the Patch app did not start its browser within ${START_WAIT_MS / 1000} seconds.`,
      );
    },
  };
}

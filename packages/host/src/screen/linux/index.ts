// Linux Screen control driver (spec/02 § Screen control): AT-SPI for the accessibility tools,
// and either X11 (xdotool + ImageMagick) or Wayland (xdg-desktop-portal) for pixels and input.

import { readlinkSync } from 'node:fs';
import { isPatchProgram } from '@patch/wire';
import type { Logger } from 'pino';
import {
  ScreenBlockedError,
  ScreenPatchError,
  ScreenUnavailableError,
  type InputGuard,
  type PointerRequest,
  type ScreenBlocked,
  type ScreenDriver,
  type ScreenElement,
  type ScreenLook,
  type ScreenProbe,
  type ScreenShot,
} from '../driver.js';
import { AtspiClient } from './atspi.js';
import { createBusFactory } from './dbus.js';
import { openTarget } from './desktop-apps.js';
import { PersonWatch } from './person.js';
import { PortalBackend } from './portal.js';
import { createRun } from './run.js';
import type { LinuxDeps } from './types.js';
import { IMAGEMAGICK_BLOCK, X11Backend, XTEST_BLOCK } from './x11.js';

export interface LinuxScreenDriverOptions {
  logger: Logger;
  env?: NodeJS.ProcessEnv;
  /** Where the driver keeps its own small files (the Wayland portal's restore token). */
  stateDir: string;
  /** False while the host's Screen control mode is Disabled: no portal prompt is raised then. */
  enabled?: () => boolean;
  /** Replace the outside world (child processes, D-Bus, clock); for tests. */
  deps?: Partial<LinuxDeps>;
}

export type LinuxSession = { kind: 'x11' } | { kind: 'wayland' } | { kind: 'none'; reason: string };

/** Which desktop session this process can reach, from its environment. */
export function detectSession(env: NodeJS.ProcessEnv): LinuxSession {
  const type = (env.XDG_SESSION_TYPE ?? '').toLowerCase();
  if (env.WAYLAND_DISPLAY || type === 'wayland') return { kind: 'wayland' };
  if (env.DISPLAY) return { kind: 'x11' };
  return {
    kind: 'none',
    reason:
      'No desktop session: neither DISPLAY nor WAYLAND_DISPLAY is set for Patch. On a computer with a desktop, start Patch from inside that session (or give its service those variables)',
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function programOf(pid: number): string | undefined {
  try {
    // The system marks a program whose file an update has replaced while it runs.
    return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '');
  } catch {
    return undefined;
  }
}

function defaultDeps(env: NodeJS.ProcessEnv, over: Partial<LinuxDeps> | undefined): LinuxDeps {
  return {
    run: over?.run ?? createRun(env),
    buses: over?.buses ?? createBusFactory(env),
    programOf: over?.programOf ?? programOf,
    now: over?.now ?? Date.now,
    sleep: over?.sleep ?? sleep,
    humanDelay: over?.humanDelay ?? (() => sleep(15 + Math.floor(Math.random() * 26))),
  };
}

export function createLinuxScreenDriver(opts: LinuxScreenDriverOptions): ScreenDriver {
  const env = opts.env ?? process.env;
  const deps = defaultDeps(env, opts.deps);
  const session = detectSession(env);
  const atspi = new AtspiClient(deps.buses, opts.logger);
  const isPatch = (pid: number): boolean => isPatchProgram(deps.programOf(pid) ?? '');
  const x11 = new X11Backend(deps, opts.logger, env, isPatch);
  const portal =
    session.kind === 'wayland'
      ? new PortalBackend({
          deps,
          logger: opts.logger,
          stateDir: opts.stateDir,
          ...(opts.enabled ? { enabled: opts.enabled } : {}),
        })
      : undefined;

  const none = (reason: string, blocked?: ScreenBlocked): ScreenProbe => ({
    reach: 'none',
    reason,
    ...(blocked ? { blocked } : {}),
    apps: [],
  });

  /** The session this call can use; throws the plain reason when there is no desktop. */
  function requireSession(): 'x11' | 'wayland' {
    if (session.kind === 'none') throw new ScreenUnavailableError(session.reason);
    return session.kind;
  }

  const input = (): X11Backend | PortalBackend => {
    const kind = requireSession();
    return kind === 'x11' ? x11 : (portal as PortalBackend);
  };

  const watch = new PersonWatch({
    now: deps.now,
    sleep: deps.sleep,
    lastInputAt: async () => (session.kind === 'none' ? undefined : input().lastInputAt()),
  });

  const driver: ScreenDriver = {
    async probe(): Promise<ScreenProbe> {
      if (session.kind === 'none') return none(session.reason);

      let atspiError: string | undefined;
      try {
        await atspi.ensure();
      } catch (err) {
        atspiError = err instanceof Error ? err.message : String(err);
        opts.logger.warn({ err: atspiError }, 'accessibility bus (AT-SPI) is not reachable');
      }
      const atspiBlock: ScreenBlocked = {
        permission: 'atspi',
        label: 'Accessibility (AT-SPI)',
        canOpenSettings: false,
      };
      const apps = atspiError === undefined ? await atspi.apps() : [];

      if (session.kind === 'x11') {
        const missing = await x11.missingPackage();
        if (missing)
          return none(`${missing.label.replace(' (package)', '')} is not installed`, missing);
        try {
          await x11.displaySize();
        } catch (err) {
          if (err instanceof ScreenBlockedError) return none(err.message, err.blocked);
          return none(
            `The X display cannot be reached: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if ((await x11.xtestPresent()) === false) {
          return none('The X server has no XTEST extension, so input cannot be sent', XTEST_BLOCK);
        }
        if (atspiError !== undefined) {
          return none(`The accessibility bus is not reachable: ${atspiError}`, atspiBlock);
        }
        if (!(await x11.hasImageMagick())) {
          return {
            reach: 'controls',
            reason: 'ImageMagick is not installed, so the screen cannot be captured',
            blocked: IMAGEMAGICK_BLOCK,
            apps,
          };
        }
        return { reach: 'full', apps };
      }

      // Wayland
      if (atspiError !== undefined) {
        return none(`The accessibility bus is not reachable: ${atspiError}`, atspiBlock);
      }
      // The accessibility tree works without the portal; pixels and input need it.
      const p = (portal as PortalBackend).status(false);
      if (!p.ready) return { reach: 'controls', reason: p.reason, blocked: p.block, apps };
      return { reach: 'full', apps };
    },

    async open(target): Promise<void> {
      requireSession();
      await watch.check();
      await openTarget(deps.run, env, target);
    },

    async look(o: { app?: string; maxChars: number }): Promise<ScreenLook> {
      requireSession();
      await watch.check();
      return atspi.look(o);
    },

    async act(ref, action, value, guard): Promise<ScreenElement> {
      requireSession();
      await watch.check();
      if (!guard.patch && isPatch(await atspi.processOf(ref))) throw new ScreenPatchError();
      return atspi.act(ref, action, value);
    },

    async reachesPatch(aim): Promise<boolean> {
      const kind = requireSession();
      if (typeof aim === 'object' && 'ref' in aim) return isPatch(await atspi.processOf(aim.ref));
      // Wayland tells no program what is under the pointer or has the keyboard.
      return kind === 'x11' && x11.reachesPatch(aim);
    },

    async screenshot(maxSide: number): Promise<ScreenShot> {
      const backend = input();
      await watch.check();
      return backend.screenshot(maxSide);
    },

    async pointer(req: PointerRequest, guard: InputGuard): Promise<void> {
      return input().pointer(req, watch.guard(guard));
    },

    async keys(keys: string[], guard: InputGuard): Promise<void> {
      return input().keys(keys, watch.guard(guard));
    },

    async type(text: string, guard: InputGuard): Promise<void> {
      return input().type(text, watch.guard(guard));
    },

    personLastSeenAt: () => watch.personLastSeenAt(),
    showSession: (banner) => watch.show(banner),
    onPerson: (listener) => watch.onPerson(listener),

    async openPermissionSettings(): Promise<void> {
      throw new Error(
        'Linux has no settings pane for this: allow it at the prompt, or install the missing package',
      );
    },

    async requestPermission(): Promise<void> {
      throw new Error('Linux asks at the portal prompt itself; there is nothing to request');
    },

    forget(): void {},

    close(): void {
      atspi.close();
      portal?.close();
    },
  };
  return driver;
}

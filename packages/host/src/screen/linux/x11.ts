// X11: input through xdotool (XTEST), the screen through ImageMagick's `import`, idle time
// through xprintidle. A missing program is `blocked: package`, named; nothing stands in for it.

import {
  ScreenBlockedError,
  ScreenDriverError,
  ScreenPatchError,
  type InputGuard,
  type PointerRequest,
  type ScreenShot,
} from '../driver.js';
import { parseChord, xdotoolChord } from './keys.js';
import { pngSize, scaleToFit } from './geometry.js';
import { RunError, type LinuxDeps, type Run } from './types.js';

export const XDOTOOL_BLOCK = {
  permission: 'package',
  label: 'xdotool (package)',
  canOpenSettings: false,
} as const;
export const IMAGEMAGICK_BLOCK = {
  permission: 'package',
  label: 'ImageMagick (package)',
  canOpenSettings: false,
} as const;
export const XTEST_BLOCK = {
  permission: 'xtest',
  label: 'XTEST extension',
  canOpenSettings: false,
} as const;

/** Wheel clicks for a scroll of this many pixels (one click ≈ 40 px, at least one). */
const PIXELS_PER_CLICK = 40;
const MAX_CLICKS = 50;
/** One character per xdotool call, so a person's key between two of ours is sampled before the next. */
const TYPE_CHUNK = 1;
const DRAG_STEPS = 8;

export function wheelClicks(pixels: number): number {
  return Math.min(MAX_CLICKS, Math.max(1, Math.round(Math.abs(pixels) / PIXELS_PER_CLICK)));
}

export class X11Backend {
  private idleWarned = false;
  /** The last mouse request, if it was refused for being on the Patch app. */
  private refusedOnPatch: string | undefined;

  constructor(
    private readonly deps: LinuxDeps,
    private readonly logger: { warn(o: object, m: string): void },
    private readonly env: NodeJS.ProcessEnv,
    private readonly isPatch: (pid: number) => boolean,
  ) {}

  private get run(): Run {
    return this.deps.run;
  }

  /** Which required programs are missing, in the order a person should install them. */
  async missingPackage(): Promise<typeof XDOTOOL_BLOCK | typeof IMAGEMAGICK_BLOCK | undefined> {
    if (!(await this.has('xdotool', ['version']))) return XDOTOOL_BLOCK;
    return undefined;
  }

  async hasImageMagick(): Promise<boolean> {
    return this.has('import', ['-version']);
  }

  private async has(cmd: string, args: string[]): Promise<boolean> {
    try {
      await this.run(cmd, args, { timeoutMs: 5_000 });
      return true;
    } catch (err) {
      if (err instanceof RunError && err.missing) return false;
      // Present but erroring (some print usage and exit non-zero): the program exists.
      return err instanceof RunError;
    }
  }

  /** The display's size, or the reason it cannot be reached. */
  async displaySize(): Promise<{ width: number; height: number }> {
    const r = await this.xdotool(['getdisplaygeometry']);
    const m = /^(\d+)\s+(\d+)/.exec(r.trim());
    if (!m) throw new ScreenDriverError(`xdotool gave an unreadable display size: ${r.trim()}`);
    return { width: Number(m[1]), height: Number(m[2]) };
  }

  /** `XTEST` present on the server; undefined when xdpyinfo is not there to tell. */
  async xtestPresent(): Promise<boolean | undefined> {
    try {
      const r = await this.run('xdpyinfo', ['-queryExtensions'], { timeoutMs: 5_000 });
      return /\bXTEST\b/.test(r.stdout);
    } catch (err) {
      if (err instanceof RunError && err.missing) return undefined;
      throw new ScreenDriverError(err instanceof Error ? err.message : String(err));
    }
  }

  private async xdotool(args: string[]): Promise<string> {
    try {
      return (await this.run('xdotool', args, { timeoutMs: 15_000 })).stdout;
    } catch (err) {
      if (err instanceof RunError) {
        if (err.missing) throw new ScreenBlockedError(XDOTOOL_BLOCK);
        if (/xtest/i.test(err.stderr)) throw new ScreenBlockedError(XTEST_BLOCK);
        throw new ScreenDriverError(err.message);
      }
      throw err;
    }
  }

  async screenshot(maxSide: number): Promise<ScreenShot> {
    const screen = await this.displaySize();
    const to = scaleToFit(screen.width, screen.height, maxSide);
    const resize =
      to.width === screen.width && to.height === screen.height
        ? []
        : ['-resize', `${to.width}x${to.height}!`];
    let png: Buffer;
    try {
      png = (
        await this.run('import', ['-silent', '-window', 'root', ...resize, 'png:-'], {
          binary: true,
          timeoutMs: 30_000,
        })
      ).stdoutBytes;
    } catch (err) {
      if (err instanceof RunError) {
        if (err.missing) throw new ScreenBlockedError(IMAGEMAGICK_BLOCK);
        throw new ScreenDriverError(err.message);
      }
      throw err;
    }
    const got = pngSize(png);
    return {
      png,
      width: got.width,
      height: got.height,
      screenWidth: screen.width,
      screenHeight: screen.height,
    };
  }

  async lastInputAt(): Promise<number | undefined> {
    try {
      // The clock is read before asking, so the answer is never later than the real input.
      const asked = this.deps.now();
      const r = await this.run('xprintidle', [], { timeoutMs: 5_000 });
      const idle = Number(r.stdout.trim());
      if (!Number.isFinite(idle))
        throw new ScreenDriverError(`xprintidle gave "${r.stdout.trim()}"`);
      return asked - idle;
    } catch (err) {
      if (err instanceof RunError && err.missing) {
        if (!this.idleWarned) {
          this.idleWarned = true;
          this.logger.warn(
            {},
            'xprintidle is not installed: Patch cannot tell when this computer was last used, so it treats it as in use',
          );
        }
        return undefined;
      }
      throw err;
    }
  }

  /** The process of the window under the pointer or with the keyboard; 0 when the window does not say. */
  private async processAt(aim: 'pointer' | 'keyboard'): Promise<number> {
    const found =
      aim === 'keyboard'
        ? await this.xdotool(['getwindowfocus'])
        : /^WINDOW=(\d+)$/m.exec(await this.xdotool(['getmouselocation', '--shell']))?.[1];
    if (found === undefined) throw new ScreenDriverError('xdotool gave no window at the pointer');
    try {
      return Number((await this.run('xdotool', ['getwindowpid', found.trim()])).stdout);
    } catch (err) {
      if (err instanceof RunError && !err.missing) return 0;
      throw err;
    }
  }

  /** X11 says what is under the pointer and not what is at a point, so a click there is known by having been refused. */
  async reachesPatch(aim: { pointer: PointerRequest } | 'keyboard'): Promise<boolean> {
    return aim === 'keyboard'
      ? this.isPatch(await this.processAt('keyboard'))
      : JSON.stringify(aim.pointer) === this.refusedOnPatch;
  }

  private async unlessPatch(aim: 'pointer' | 'keyboard', guard: InputGuard): Promise<void> {
    if (!guard.patch && this.isPatch(await this.processAt(aim))) throw new ScreenPatchError();
  }

  async pointer(req: PointerRequest, guard: InputGuard): Promise<void> {
    this.refusedOnPatch = undefined;
    try {
      await this.point(req, guard);
    } catch (err) {
      if (err instanceof ScreenPatchError) this.refusedOnPatch = JSON.stringify(req);
      throw err;
    }
  }

  private async point(req: PointerRequest, guard: InputGuard): Promise<void> {
    const at = (x: number, y: number) => [String(Math.round(x)), String(Math.round(y))];
    /** Presses where the pointer now is. */
    const press = (args: string[]) =>
      guard.input(async () => {
        await this.unlessPatch('pointer', guard);
        return this.xdotool(args);
      });
    switch (req.action) {
      case 'move':
        await guard.input(() => this.xdotool(['mousemove', ...at(req.x, req.y)]));
        return;
      case 'click':
      case 'double_click':
      case 'right_click': {
        await guard.input(() => this.xdotool(['mousemove', ...at(req.x, req.y)]));
        const button = req.action === 'right_click' ? '3' : '1';
        await press(
          req.action === 'double_click'
            ? ['click', '--repeat', '2', '--delay', '80', button]
            : ['click', button],
        );
        return;
      }
      case 'drag': {
        if (req.toX === undefined || req.toY === undefined)
          throw new ScreenDriverError('drag needs toX and toY');
        const { toX, toY } = req;
        await guard.input(() => this.xdotool(['mousemove', ...at(req.x, req.y)]));
        await press(['mousedown', '1']);
        try {
          for (let i = 1; i <= DRAG_STEPS; i++) {
            const f = i / DRAG_STEPS;
            await guard.input(() =>
              this.xdotool([
                'mousemove',
                ...at(req.x + (toX - req.x) * f, req.y + (toY - req.y) * f),
              ]),
            );
          }
          await this.unlessPatch('pointer', guard);
        } catch (err) {
          // Dropped back where it came from: never on the Patch app, which nobody allowed.
          if (err instanceof ScreenPatchError)
            await guard.release(() => this.xdotool(['mousemove', ...at(req.x, req.y)]));
          throw err;
        } finally {
          await guard.release(() => this.xdotool(['mouseup', '1']));
        }
        return;
      }
      case 'scroll': {
        await guard.input(() => this.xdotool(['mousemove', ...at(req.x, req.y)]));
        const sy = req.scrollY ?? 0;
        const sx = req.scrollX ?? 0;
        if (sy !== 0) {
          await press([
            'click',
            '--repeat',
            String(wheelClicks(sy)),
            '--delay',
            '15',
            sy > 0 ? '5' : '4',
          ]);
        }
        if (sx !== 0) {
          await press([
            'click',
            '--repeat',
            String(wheelClicks(sx)),
            '--delay',
            '15',
            sx > 0 ? '7' : '6',
          ]);
        }
        return;
      }
    }
  }

  async keys(keys: string[], guard: InputGuard): Promise<void> {
    const chords = keys.map((k) => xdotoolChord(parseChord(k))); // reject a bad name before pressing any
    for (let i = 0; i < chords.length; i++) {
      if (i > 0) await this.deps.humanDelay();
      await guard.input(async () => {
        await this.unlessPatch('keyboard', guard);
        return this.xdotool(['key', '--', chords[i] as string]);
      });
    }
  }

  async type(text: string, guard: InputGuard): Promise<void> {
    const chars = [...text];
    for (let i = 0; i < chars.length; i += TYPE_CHUNK) {
      if (i > 0) await this.deps.humanDelay();
      await guard.input(async () => {
        await this.unlessPatch('keyboard', guard);
        return this.xdotool(['type', '--', chars.slice(i, i + TYPE_CHUNK).join('')]);
      });
    }
  }
}

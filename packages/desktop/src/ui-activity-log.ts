// UI activity log — what the desktop app was showing, so a past moment can be
// reconstructed ("Secure Keyboard Entry stuck on with Patch in front: which
// screen was it?"). ~/.patch/logs/ui.log beside daemon.log, one line per event,
// two files of at most 5 MB (ui.log + ui.log.1). Never content or keystrokes:
// URLs are logged without query string or fragment, and a password field is
// only ever reported as "focused" or "left".
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';

export const UI_LOG_MAX_BYTES = 5 * 1024 * 1024;

/** Origin + path only: queries and fragments carry tokens and ids, not screens. */
export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return `${u.protocol}…`;
    return `${u.origin === 'null' ? u.protocol : u.origin}${u.pathname}`;
  } catch {
    return '(unparseable url)';
  }
}

export function formatLine(at: Date, event: string, detail: string): string {
  return `${at.toISOString()} ${event}${detail ? ` ${detail.replace(/\s+/g, ' ')}` : ''}\n`;
}

export class UiLog {
  constructor(
    private readonly file: string,
    private readonly maxBytes = UI_LOG_MAX_BYTES,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Append one event. A failed write is reported on stderr, never swallowed. */
  write(event: string, detail = ''): void {
    try {
      if (existsSync(this.file) && statSync(this.file).size >= this.maxBytes) {
        renameSync(this.file, `${this.file}.1`);
      }
      appendFileSync(this.file, formatLine(this.now(), event, detail));
    } catch (err) {
      process.stderr.write(`ui log: could not write ${this.file}: ${(err as Error).message}\n`);
    }
  }
}

let instance: UiLog | null = null;

export function initUiLog(file: string): UiLog {
  instance = new UiLog(file);
  return instance;
}

/** Record a UI event. Using this before initUiLog is a bug and says so. */
export function uiLog(event: string, detail = ''): void {
  if (!instance) {
    process.stderr.write(`ui log: "${event}" written before initUiLog\n`);
    return;
  }
  instance.write(event, detail);
}

/** Console marker the injected page script uses to report password-field focus. */
export const PASSWORD_MARKER = '__patch_ui__:password:';

/**
 * Runs in every frame of every web contents. Reports focus entering/leaving a
 * password input (shadow DOM included) through console.debug with a marker the
 * main process picks up; no value is ever read.
 */
export const PASSWORD_WATCH_SCRIPT = `(() => {
  if (window.__patchUiPwWatch) return;
  window.__patchUiPwWatch = true;
  const isPw = (el) => {
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return !!el && el.tagName === 'INPUT' && el.type === 'password';
  };
  let inPw = false;
  const report = (now) => {
    if (now === inPw) return;
    inPw = now;
    console.debug('${PASSWORD_MARKER}' + (now ? 'focus' : 'leave'));
  };
  const check = () => report(isPw(document.activeElement));
  document.addEventListener('focusin', check, true);
  document.addEventListener('focusout', () => setTimeout(check, 0), true);
  window.addEventListener('blur', () => report(false));
  window.addEventListener('pagehide', () => report(false));
  check();
})();`;

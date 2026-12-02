// Wires the UI activity log (ui-activity-log.ts) to Electron: windows, every
// web contents (main app, in-app browser, popups) and password-field focus.
import { app, BrowserWindow, webContents, type WebContents } from 'electron';
import { PASSWORD_MARKER, PASSWORD_WATCH_SCRIPT, redactUrl, uiLog } from './ui-activity-log';

const label = (wc: WebContents): string => `wc${wc.id}`;

function watchWebContents(wc: WebContents): void {
  const id = label(wc);
  const where = (): string => redactUrl(wc.getURL());
  uiLog('contents-created', `${id} type=${wc.getType()}`);
  wc.on('did-navigate', (_e, url) => uiLog('navigate', `${id} ${redactUrl(url)}`));
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) uiLog('route', `${id} ${redactUrl(url)}`);
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) uiLog('load-failed', `${id} ${redactUrl(url)} ${code} ${desc}`);
  });
  wc.on('render-process-gone', (_e, d) => uiLog('renderer-gone', `${id} ${where()} ${d.reason}`));
  wc.on('destroyed', () => uiLog('contents-destroyed', id));
  // Every frame, not just the top one: login forms live in iframes.
  const inject = (): void => {
    if (wc.isDestroyed()) return;
    for (const frame of wc.mainFrame.framesInSubtree) {
      frame.executeJavaScript(PASSWORD_WATCH_SCRIPT).catch((err: unknown) => {
        uiLog('password-watch-failed', `${id} ${(err as Error).message}`);
      });
    }
  };
  wc.on('dom-ready', inject);
  wc.on('did-frame-finish-load', inject);
  wc.on('console-message', (_e, _level, message) => {
    if (!message.startsWith(PASSWORD_MARKER)) return;
    uiLog(`password-${message.slice(PASSWORD_MARKER.length)}`, `${id} ${where()}`);
  });
  wc.on('focus', () => uiLog('contents-focus', `${id} ${where()}`));
}

function watchWindow(win: BrowserWindow): void {
  const id = `win${win.id}`;
  const wcId = (): string => (win.isDestroyed() ? '' : label(win.webContents));
  uiLog('window-created', `${id} ${wcId()}`);
  const events = ['focus', 'blur', 'show', 'hide', 'minimize', 'restore'] as const;
  for (const ev of events) {
    win.on(ev as 'focus', () => uiLog(`window-${ev}`, `${id} ${wcId()}`));
  }
  win.on('closed', () => uiLog('window-closed', id));
}

export function attachUiActivityLog(): void {
  for (const wc of webContents.getAllWebContents()) {
    watchWebContents(wc);
  }
  app.on('web-contents-created', (_e, wc) => watchWebContents(wc));
  app.on('browser-window-created', (_e, win) => watchWindow(win));
  for (const win of BrowserWindow.getAllWindows()) watchWindow(win);
  app.on('browser-window-focus', () => uiLog('app-focus'));
  app.on('browser-window-blur', () => uiLog('app-blur'));
  uiLog('app-start', `v${app.getVersion()} pid=${process.pid}`);
}

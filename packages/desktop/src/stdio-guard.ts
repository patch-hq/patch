import { appendFileSync } from 'node:fs';

interface ErrorEmitter {
  on(event: 'error', listener: (err: NodeJS.ErrnoException) => void): unknown;
}

/**
 * A closed stdout/stderr (terminal or parent process gone) makes console.log
 * emit EPIPE, which with no listener is an uncaught exception in main. Only
 * EPIPE is swallowed; any other stream error is rethrown.
 */
export function ignoreStreamEpipe(stream: ErrorEmitter): void {
  stream.on('error', (err) => {
    if (err.code === 'EPIPE') return;
    throw err;
  });
}

/** Logger shape electron-updater expects, writing to a file instead of the console. */
export function createFileLogger(file: string) {
  const write = (level: string, message: unknown): void => {
    const text = message instanceof Error ? (message.stack ?? message.message) : String(message);
    try {
      appendFileSync(file, `${new Date().toISOString()} ${level} ${text}\n`);
    } catch (err) {
      process.stderr.write(`Could not write ${file}: ${(err as Error).message}\n`);
    }
  };
  return {
    info: (m?: unknown) => write('info', m),
    warn: (m?: unknown) => write('warn', m),
    error: (m?: unknown) => write('error', m),
    debug: (m: string) => write('debug', m),
  };
}

/** Chromium network-stack failure ("net::ERR_HTTP2_PROTOCOL_ERROR", "net::ERR_INTERNET_DISCONNECTED", ...). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof Error && /^net::ERR_[A-Z0-9_]+/.test(err.message);
}

/**
 * An offline or dropped connection makes a main-process request (the updater's
 * download, mostly) emit a net::ERR_* error that nothing listens for; Electron
 * answers an uncaught exception with a modal dialog, over a window that is
 * already showing "Reconnecting…". Network errors are logged and survived —
 * every caller retries on its own schedule. Anything else is rethrown so a real
 * bug still surfaces.
 */
export function survivesNetworkErrors(
  proc: { on(event: 'uncaughtException', l: (err: Error) => void): unknown },
  log: (line: string) => void,
): void {
  proc.on('uncaughtException', (err) => {
    if (isNetworkError(err)) {
      log(`[patch] network error ignored in main process: ${err.message}`);
      return;
    }
    throw err;
  });
}

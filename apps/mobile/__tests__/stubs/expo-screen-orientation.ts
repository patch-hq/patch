// expo-screen-orientation stand-in for unit tests: records the locks the app
// asks for, in order, and lets a test make one fail.

export const OrientationLock = {
  DEFAULT: 'DEFAULT',
  PORTRAIT_UP: 'PORTRAIT_UP',
} as const;

export const __calls: string[] = [];
let failWith: Error | null = null;

export function __resetScreenOrientation(): void {
  __calls.length = 0;
  failWith = null;
}
export function __failNext(e: Error): void {
  failWith = e;
}

async function record(call: string): Promise<void> {
  __calls.push(call);
  if (failWith) {
    const e = failWith;
    failWith = null;
    throw e;
  }
}

export function unlockAsync(): Promise<void> {
  return record('unlock');
}
export function lockAsync(lock: string): Promise<void> {
  return record(`lock:${lock}`);
}

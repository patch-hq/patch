// One line into the console and, in the desktop app, its log (`~/.patch/logs/ui.log`, prefixed
// `call-audio`). Outside the desktop app there is no log to write to and only the console gets it.
export function logCall(detail: string): void {
  console.info(`[patch-voice] ${detail}`);
  const bridge = (typeof window === 'undefined' ? undefined : window) as
    | { patch?: { logCallAudio?: (detail: string) => void } }
    | undefined;
  bridge?.patch?.logCallAudio?.(detail);
}

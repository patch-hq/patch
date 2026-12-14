// One line into the console and, in the desktop app, its log (`~/.patch/logs/ui.log`, prefixed
// `call-audio`). Outside the desktop app there is no log to write to and only the console gets it.
// A direct call also takes every line (`followCallLog`), so its host log carries them under the call's id.
let follower: ((detail: string) => void) | null = null;

/** Send each line logged from now on to `follow`, until the returned function is called. */
export function followCallLog(follow: (detail: string) => void): () => void {
  follower = follow;
  return () => {
    if (follower === follow) follower = null;
  };
}

export function logCall(detail: string): void {
  console.info(`[patch-voice] ${detail}`);
  const bridge = (typeof window === 'undefined' ? undefined : window) as
    | { patch?: { logCallAudio?: (detail: string) => void } }
    | undefined;
  bridge?.patch?.logCallAudio?.(detail);
  follower?.(detail);
}

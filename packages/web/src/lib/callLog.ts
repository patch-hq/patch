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

let detailOn = false;

/** Follow the account's `developerLogging` switch (spec/21): detail lines are written only while it is on. */
export function setCallDetail(on: boolean): void {
  detailOn = on;
}

/** A line only developer logging asks for: levels and the like, never what is said. */
export function logCallDetail(detail: string): void {
  if (detailOn) logCall(detail);
}

/** Feeds frame energy in; once a second, while detail is on, logs the mic's rms and peak since the last line. */
export function createLevelLog(
  label: string,
  everyMs = 1000,
  now: () => number = Date.now,
): (meanSquare: number) => void {
  let since = now();
  let peak = 0;
  let sum = 0;
  let frames = 0;
  return (meanSquare) => {
    const rms = Math.sqrt(meanSquare);
    peak = Math.max(peak, rms);
    sum += meanSquare;
    frames++;
    if (now() - since < everyMs) return;
    logCallDetail(
      `${label} level rms=${Math.sqrt(sum / frames).toFixed(4)} peak=${peak.toFixed(4)}`,
    );
    since = now();
    peak = 0;
    sum = 0;
    frames = 0;
  };
}

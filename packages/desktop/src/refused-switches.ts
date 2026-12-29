// The packaged app hands its page to no other program (spec/11 § Desktop app
// hardening). The Node inspector, ELECTRON_RUN_AS_NODE and NODE_OPTIONS are off by
// fuse (scripts/electron-policy.cjs); Chromium's own switches have none, so the app
// reads them as it starts, before Chromium acts on them.

/** Chromium's debugging ports, and the switches that start its processes under a program the caller names. */
export const REFUSED_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'gpu-launcher',
  'browser-subprocess-path',
];

/**
 * Why this run must stop, or null. `inspected` is whether the Node inspector is on, which
 * in a packaged app only the inspector fuse allows: a copy made for tests
 * (scripts/inspectable-copy.cjs), never a build that ships.
 */
export function refusal(run: {
  packaged: boolean;
  inspected: boolean;
  hasSwitch(name: string): boolean;
}): string | null {
  if (!run.packaged || run.inspected) return null;
  const name = REFUSED_SWITCHES.find((s) => run.hasSwitch(s));
  return name ? `Patch does not run with --${name}: another program could act in it as you.` : null;
}

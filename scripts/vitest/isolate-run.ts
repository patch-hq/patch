// Vitest globalSetup shared by every package: the run is isolated from this
// machine's own Patch and its home (scripts/test-isolation/isolate.mjs), and its
// folder, which is also its TMPDIR, is removed when the run ends. Workers inherit
// it because globalSetup runs before they are spawned.
import { isolate } from '../test-isolation/isolate.mjs';

let restore = (): void => {};

export function setup(): void {
  restore = isolate();
}

export function teardown(): void {
  restore();
}

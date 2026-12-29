// The app as it ships takes no orders from the program that starts it (spec/11 § Desktop
// app hardening). The Node inspector, ELECTRON_RUN_AS_NODE and NODE_OPTIONS are off by
// fuse (scripts/electron-policy.cjs); Chromium's switches and Patch's own test variables
// have none, so the app reads them as it starts, before Chromium or anything here acts on them.

import { OPENED_AT_LOGIN_ARG } from './keep-running';
import { OPEN_WHILE_INSTALLING_ARG } from './shipit';

/**
 * What development and tests set to point a run at a server, a data folder or a recording.
 * PATCH_AUDIO_* are read by the audio helper, which gets this process's environment.
 */
export const TEST_ENV = [
  'PATCH_DESKTOP_SERVER_URL',
  'PATCH_USER_DATA_DIR',
  'PATCH_AUDIO_TAP_FILE',
  'PATCH_AUDIO_MIC_FEED',
  'PATCH_AUDIO_SPEAKERS_FEED',
];

const OWN_SWITCHES = [OPEN_WHILE_INSTALLING_ARG, OPENED_AT_LOGIN_ARG].map((s) => s.slice(2));

/** Those a Linux desktop needs: the AppImage's launcher passes no-sandbox, the rest pick a keyring or a display. */
const LINUX_SWITCHES = [
  'no-sandbox',
  'password-store',
  'ozone-platform',
  'ozone-platform-hint',
  'enable-wayland-ime',
  'wayland-text-input-version',
  'disable-gpu',
  'force-device-scale-factor',
];

/** Why a shipped app started with `argv` must stop, or null. Reads it as Chromium does. */
export function refusal(argv: readonly string[], platform: NodeJS.Platform): string | null {
  const taken = platform === 'linux' ? [...OWN_SWITCHES, ...LINUX_SWITCHES] : OWN_SWITCHES;
  for (const arg of argv.slice(1).map((a) => a.trim())) {
    if (arg === '--') return null;
    if (!arg.startsWith('-') || arg === '-') continue;
    const name = arg.replace(/^--?/, '').split('=')[0]!;
    if (!taken.includes(name)) {
      return `Patch does not run with --${name}: another program could act in it as you.`;
    }
  }
  return null;
}

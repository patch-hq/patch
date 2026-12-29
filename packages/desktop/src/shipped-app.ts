// The app as it ships takes no orders from the program that starts it (spec/11 § Desktop
// app hardening). The Node inspector, ELECTRON_RUN_AS_NODE and NODE_OPTIONS are off by
// fuse (scripts/electron-policy.cjs); Chromium's switches and the environment have none, so
// the app reads them as it starts, before Chromium or anything here acts on them.

import { OPENED_AT_LOGIN_ARG } from './keep-running';
import { OPEN_WHILE_INSTALLING_ARG } from './shipit';

/** What macOS gives an app it opens. What names a program or a folder is set below, not taken. */
const MAC_ENV = /^(USER|LOGNAME|LANG|LC_\w+|TZ|__CF\w+|XPC_\w+)$/;
/** On Linux the desktop, the keyring and the AppImage each pass their own, so only these are taken away. */
const NOT_ON_LINUX = /^(PATCH_\w+|NODE_\w+|SSLKEYLOGFILE)$/;
/** The global shortcuts, which are a person's to choose. */
const SHORTCUTS = /^PATCH_GLOBAL_(CALL_)?HOTKEY$/;
/** One that ordinary typing does not press. */
const SHORTCUT =
  /^F\d+$|\b(Command|Cmd|Control|Ctrl|CommandOrControl|CmdOrCtrl|Alt|Option|AltGr|Super|Meta)\+/i;

/** Who the app runs as, and their folders, from the system. */
export interface Person {
  shell: string | null;
  homedir: string;
  tmpdir(): string;
}

/**
 * Leaves in `env` only what the shipped app reads or hands on. On a Mac a program it starts by name is always the
 * system's own, because that program acts with the microphone and Accessibility the person gave Patch.
 */
export function settleEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, person: Person): void {
  const linux = platform === 'linux';
  for (const [name, value = ''] of Object.entries(env)) {
    const taken = linux ? !NOT_ON_LINUX.test(name) : MAC_ENV.test(name);
    if (!taken && !(SHORTCUTS.test(name) && SHORTCUT.test(value))) delete env[name];
  }
  if (linux) return;
  env['PATH'] = '/usr/bin:/bin:/usr/sbin:/sbin';
  env['HOME'] = person.homedir;
  env['TMPDIR'] = person.tmpdir();
  if (person.shell) env['SHELL'] = person.shell;
}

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

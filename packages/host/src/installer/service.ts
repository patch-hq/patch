// Registering the machine with the host's own service manager.
//
// spec/02 § Runtime and installation: "The OS service manager owns its
// lifecycle: launchd on macOS, a systemd user unit on Linux, with
// restart-on-failure and start-at-boot. It runs through logout, surface
// disconnects, and any app on the same host closing."
//
// Two hard rules come out of spec/02 § Stack and § Runtime and installation:
//
//   * The service runs as the invoking user, under that user's HOME. Nothing
//     here is installed system-wide and nothing runs as root.
//   * The unit carries NO working directory. Every path the host keeps is
//     resolved from the user's HOME (`~/.patch/...`), so a working directory
//     would be a second, contradictory answer to "where does its state live".
//
// NO FALLBACK: if the service manager refuses the registration we report what
// it said and stop. We never "just run it" in the background instead — that is
// exactly the thing that runs once and is gone at the next reboot.

import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { installerLog } from './runLog.js';

const execFileAsync = promisify(execFile);

export type ServiceManager = 'launchd' | 'systemd';

/** The one service label / unit name a host's patch host is known by. */
export const SERVICE_LABEL = 'io.github.patch-hq.host';
export const SYSTEMD_UNIT = 'patch-host.service';

/**
 * The names a host installed before the host rename carries. Registering
 * the new service removes these; they go with the rename's final phase.
 */
export const LEGACY_SERVICE_LABELS = [
  'me.tomchambers.patch-daemon',
  'me.tomchambers.patch-host',
] as const;
export const LEGACY_SYSTEMD_UNIT = 'patch-daemon.service';

export interface ServiceDefinition {
  /** Absolute path of the pinned Node runtime in the install. */
  nodePath: string;
  /** Absolute path of the bundled host program. */
  programPath: string;
  /** Environment the service runs with. */
  env: Record<string, string>;
  /**
   * Credentials the service runs with. systemd reads them from a 0600
   * EnvironmentFile so they are not written into the unit; launchd has no
   * equivalent, so there they join `env` in the plist.
   */
  secretEnv?: Record<string, string>;
  /** The user's HOME — where the unit and the logs go. */
  home: string;
  /** Numeric uid, for launchd's per-user domain. */
  uid: number;
}

export class ServiceRegistrationError extends Error {
  constructor(
    readonly command: string,
    readonly detail: string,
  ) {
    super(
      `could not register the service with ${command}: ${detail}\n` +
        'Nothing was started. A host that is not under the service manager would ' +
        'run once and be gone at the next reboot, so the install stops here.',
    );
    this.name = 'ServiceRegistrationError';
  }
}

export function launchdPlistPath(home: string): string {
  return join(home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
}

export function systemdSecretsPath(home: string): string {
  return join(home, '.patch', 'daemon-secrets.env');
}

/** systemd EnvironmentFile syntax: KEY="value", with \ and " escaped. */
export function systemdSecretsFile(secrets: Record<string, string>): string {
  return Object.entries(secrets)
    .map(([k, v]) => `${k}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\n`)
    .join('');
}

export function systemdUnitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT);
}

export function legacySystemdUnitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', LEGACY_SYSTEMD_UNIT);
}

export function legacyLaunchdPlistPath(home: string, label: string): string {
  return join(home, 'Library', 'LaunchAgents', `${label}.plist`);
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function xmlUnescape(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/** The PATH the registered launchd agent already runs with, or undefined when there is no agent or it carries none. */
export function registeredLaunchdPath(home: string): string | undefined {
  const path = launchdPlistPath(home);
  if (!existsSync(path)) return undefined;
  const found = /<key>PATH<\/key><string>([^<]*)<\/string>/.exec(readFileSync(path, 'utf8'))?.[1];
  return found ? xmlUnescape(found) : undefined;
}

/**
 * launchd job. `RunAtLoad` is start-at-boot; `KeepAlive=true`
 * is always-restart (whatever stopped it, including SIGTERM from another
 * process, it comes back; `launchctl bootout` still stops it). Deliberately NO `WorkingDirectory`.
 */
export function launchdPlist(def: ServiceDefinition, systemHost = false): string {
  const envEntries = Object.entries({ ...def.env, ...def.secretEnv })
    .map(([k, v]) => `      <key>${xmlEscape(k)}</key><string>${xmlEscape(v)}</string>`)
    .join('\n');
  const logDir = join(def.home, '.patch', 'logs');
  // A system job runs as root unless it is told whose job it is. The host
  // runs as the invoking user and nobody else (spec/02 § Runtime and
  // installation), so a system-domain install names that user explicitly.
  const asUser = systemHost
    ? `  <key>UserName</key><string>${xmlEscape(def.env['USER'] ?? '')}</string>\n`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
${asUser}  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(def.nodePath)}</string>
    <string>${xmlEscape(def.programPath)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${xmlEscape(join(logDir, 'daemon.log'))}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(join(logDir, 'daemon.log'))}</string>
</dict>
</plist>
`;
}

/**
 * systemd user unit. `Restart=always` and `WantedBy=default.target` are the
 * always-restart / start-at-boot pair; lingering (enabled separately) is
 * what carries it through logout. Deliberately NO `WorkingDirectory=`.
 */
export function systemdUnit(def: ServiceDefinition): string {
  const env = Object.entries(def.env)
    // In a quoted systemd value a backslash is an escape and `%` starts a specifier.
    .map(
      ([k, v]) =>
        `Environment="${k}=${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`,
    )
    .join('\n');
  const logPath = join(def.home, '.patch', 'logs', 'daemon.log');
  const secrets =
    def.secretEnv !== undefined && Object.keys(def.secretEnv).length > 0
      ? `EnvironmentFile=${systemdSecretsPath(def.home)}\n`
      : '';
  return `[Unit]
Description=Patch daemon
Documentation=https://github.com/patch-hq/patch
After=network-online.target

[Service]
Type=simple
ExecStart=${def.nodePath} ${def.programPath}
${env}
${secrets}Restart=always
RestartSec=5
OOMPolicy=continue
KillMode=process
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`;
}

async function run(
  file: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv } = {},
): Promise<{ stdout: string; stderr: string }> {
  // Every service-manager step is logged with its result, so a job left
  // unloaded is visible afterwards: which step ran last, and what it said.
  const cmd = `${file} ${args.join(' ')}`;
  try {
    const res = await execFileAsync(file, args, {
      encoding: 'utf8',
      ...(opts.env ? { env: opts.env } : {}),
    });
    installerLog(`ok: ${cmd}`);
    return res;
  } catch (err) {
    const e = err as { code?: unknown; stderr?: string };
    installerLog(`FAILED (${String(e.code)}): ${cmd} — ${(e.stderr ?? '').trim() || detail(err)}`);
    throw err;
  }
}

function detail(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const text = (e.stderr ?? '').trim();
  return text.length > 0 ? text : (e.message ?? String(err));
}

/**
 * What the service manager says about the registered job RIGHT NOW.
 *
 * `pid` is what makes a crash loop visible: a unit that is "running" at two
 * instants under two different pids has died and been restarted in between,
 * which is exactly the state an installer must never report as success.
 */
export interface ServiceRunState {
  running: boolean;
  pid?: number;
  /** The service manager's own words — printed verbatim when it is not up. */
  detail: string;
}

export interface ServiceOps {
  /** Write the unit and register it with the service manager. Does not start. */
  register(def: ServiceDefinition): Promise<{ unitPath: string; notes: string[] }>;
  /** Start (or restart) the registered service. */
  start(def: ServiceDefinition): Promise<void>;
  /** Human-readable status, straight from the service manager. */
  status(def: ServiceDefinition): Promise<string>;
  /** Is the job actually up, and under which pid (spec/11 § Deploy guide: verify, don't trust exit 0). */
  runState(def: ServiceDefinition): Promise<ServiceRunState>;
}

/** Bytes in the host log now: the mark to pass as `sinceByte` to read only what a new start wrote. */
export function hostLogSize(home: string): number {
  const path = join(home, '.patch', 'logs', 'daemon.log');
  return existsSync(path) ? statSync(path).size : 0;
}

/**
 * The host's own last words, for an installer that has to explain why the
 * service it just started is not running. Without this the user is told "it
 * failed" and has to go and find the log themselves.
 */
export function hostLogTail(home: string, lines = 20, sinceByte = 0): string {
  const path = join(home, '.patch', 'logs', 'daemon.log');
  if (!existsSync(path)) return `(no host log at ${path})`;
  const text = readFileSync(path).subarray(sinceByte).toString('utf8').trimEnd();
  if (text.length === 0) return `(${path} is empty)`;
  return text.split('\n').slice(-lines).join('\n');
}

/**
 * launchd has two ways to own a per-user background process, and which one this
 * host can have is not a preference — it is what the host allows.
 *
 *   * A system host in `/Library/LaunchDaemons`, running as this user via
 *     `UserName`. It starts at boot before anyone logs in and keeps running
 *     through logout, which is what spec/02's "runs through logout, ... and any
 *     app on the same host closing" asks for. Installing it needs root, so
 *     it is available exactly when this user already has passwordless sudo on
 *     their own host.
 *   * A LaunchAgent in `~/Library/LaunchAgents`, bootstrapped into `gui/<uid>`.
 *     No privileges needed, starts at login, restarts on failure — and ends
 *     with the login session. (`user/<uid>` is not an alternative: modern macOS
 *     refuses to bootstrap into it at all, root or not.)
 *
 * When only the second is available the installer SAYS so, and prints the one
 * command that changes it. The difference is stated out loud, never papered
 * over.
 */
const SYSTEM_PLIST_PATH = `/Library/LaunchDaemons/${SERVICE_LABEL}.plist`;

async function canElevate(): Promise<boolean> {
  return run('sudo', ['-n', 'true']).then(
    () => true,
    () => false,
  );
}

interface LaunchdMode {
  /** `system` or `gui/<uid>`. */
  domain: string;
  target: string;
  plistPath: string;
  launchctl: (args: string[]) => Promise<{ stdout: string; stderr: string }>;
  survivesLogout: boolean;
}

async function launchdMode(def: ServiceDefinition): Promise<LaunchdMode> {
  if (await canElevate()) {
    return {
      domain: 'system',
      target: `system/${SERVICE_LABEL}`,
      plistPath: SYSTEM_PLIST_PATH,
      launchctl: (args) => run('sudo', ['-n', 'launchctl', ...args]),
      survivesLogout: true,
    };
  }
  return {
    domain: `gui/${def.uid}`,
    target: `gui/${def.uid}/${SERVICE_LABEL}`,
    plistPath: launchdPlistPath(def.home),
    launchctl: (args) => run('launchctl', args),
    survivesLogout: false,
  };
}

/**
 * Is the job already loaded from exactly the plist we would write now, with no
 * copy in the other domain? Then nothing about its registration needs to change.
 */
async function launchdJobUnchanged(
  def: ServiceDefinition,
  mode: LaunchdMode,
  agentPath: string,
): Promise<boolean> {
  const system = mode.domain === 'system';
  if (system ? existsSync(agentPath) : existsSync(SYSTEM_PLIST_PATH)) return false;
  let current: string;
  try {
    current = system
      ? (await run('sudo', ['-n', 'cat', SYSTEM_PLIST_PATH])).stdout
      : readFileSync(agentPath, 'utf8');
  } catch {
    return false;
  }
  if (current !== launchdPlist(def, system)) return false;
  return mode.launchctl(['print', mode.target]).then(
    () => true,
    () => false,
  );
}

/**
 * Set when `register` booted the job out and back in during this process. That
 * job has just been started by launchd (RunAtLoad), so `start` must not
 * SIGTERM it: killing a host that is still coming up leaves it in launchd's
 * restart throttle (state=spawn) and the install reports it as not running.
 */
let launchdJobJustBootstrapped = false;

export const launchdOps: ServiceOps = {
  async register(def) {
    launchdJobJustBootstrapped = false;
    mkdirSync(join(def.home, '.patch', 'logs'), { recursive: true });
    const mode = await launchdMode(def);
    const agentPath = launchdPlistPath(def.home);
    const otherDomainNotes: string[] = [];
    // A host installed before the rename carries the old label. Two jobs
    // would fight over the host's port, so the old one goes first. This kills
    // the running host; the installer outlives it in its own process group.
    for (const legacyLabel of LEGACY_SERVICE_LABELS) {
      const legacyPlist = legacyLaunchdPlistPath(def.home, legacyLabel);
      await run('launchctl', ['bootout', `gui/${def.uid}/${legacyLabel}`]).catch(() => undefined);
      if (existsSync(legacyPlist)) {
        rmSync(legacyPlist, { force: true });
        otherDomainNotes.push(`removed the pre-rename LaunchAgent at ${legacyPlist}`);
      }
      if (mode.domain === 'system') {
        const legacySystem = `/Library/LaunchDaemons/${legacyLabel}.plist`;
        await run('sudo', ['-n', 'launchctl', 'bootout', `system/${legacyLabel}`]).catch(
          () => undefined,
        );
        if (existsSync(legacySystem)) {
          await run('sudo', ['-n', 'rm', legacySystem]);
          otherDomainNotes.push(`removed the pre-rename system job at ${legacySystem}`);
        }
      }
    }
    // Re-registering boots the whole job out, and a chat's turn runner belongs
    // to that job as far as launchd is concerned: 2026-11-11, every chat that
    // was running died with the update. So when the job is already loaded from
    // a plist identical to the one we would write, it is left exactly as it is
    // and `start` restarts only the host process.
    if (await launchdJobUnchanged(def, mode, agentPath)) {
      return {
        unitPath: mode.plistPath,
        notes: [
          ...otherDomainNotes,
          `launchd job ${SERVICE_LABEL} already registered with this definition — left loaded so running chats keep going`,
        ],
      };
    }
    if (mode.domain === 'system') {
      // ONE label, ONE job. macOS auto-bootstraps anything in
      // ~/Library/LaunchAgents at login, so a plist left there beside a system
      // job gives the host two hosts under one label after a reboot — the
      // second crash-looping forever on the first's port. The other domain is
      // booted out and its plist removed, every time, so this host can only
      // ever carry the job we just registered.
      await run('launchctl', ['bootout', `gui/${def.uid}/${SERVICE_LABEL}`]).catch(() => undefined);
      if (existsSync(agentPath)) {
        rmSync(agentPath, { force: true });
        otherDomainNotes.push(
          `removed the LaunchAgent copy at ${agentPath} — this host runs the system job, ` +
            'and two jobs under one label would fight over the host’s port at every login',
        );
      }
      // The plist carries this host's credentials, so it is written 0600 and
      // installed as root-owned 0600 — never a world-readable copy under HOME.
      const staged = join(def.home, '.patch', `${SERVICE_LABEL}.plist`);
      writeFileSync(staged, launchdPlist(def, true), { encoding: 'utf8', mode: 0o600 });
      chmodSync(staged, 0o600);
      installerLog(`ok: staged plist for ${SYSTEM_PLIST_PATH}`);
      try {
        await run('sudo', ['-n', 'cp', staged, SYSTEM_PLIST_PATH]);
        await run('sudo', ['-n', 'chown', 'root:wheel', SYSTEM_PLIST_PATH]);
        await run('sudo', ['-n', 'chmod', '600', SYSTEM_PLIST_PATH]);
      } catch (err) {
        throw new ServiceRegistrationError(`installing ${SYSTEM_PLIST_PATH}`, detail(err));
      } finally {
        rmSync(staged, { force: true });
      }
    } else {
      // The mirror image: a LaunchAgent install must not leave a system job
      // behind either. We are here because this user cannot elevate, so a
      // system plist that IS there cannot be removed from here — it is
      // reported loudly with the one command that removes it, never ignored.
      mkdirSync(dirname(agentPath), { recursive: true });
      writeFileSync(agentPath, launchdPlist(def, false), { encoding: 'utf8', mode: 0o600 });
      chmodSync(agentPath, 0o600);
      installerLog(`ok: wrote plist ${agentPath}`);
      if (existsSync(SYSTEM_PLIST_PATH)) {
        otherDomainNotes.push(
          `WARNING: a system job is also installed at ${SYSTEM_PLIST_PATH}. Two jobs under one ` +
            'label will fight over the host’s port. Remove it with: ' +
            `sudo launchctl bootout system/${SERVICE_LABEL}; sudo rm ${SYSTEM_PLIST_PATH}`,
        );
      }
    }
    // A re-run replaces the previous registration. Booting out a job that isn't
    // loaded is not an error condition, it is the idempotent half of "register".
    await mode.launchctl(['bootout', mode.target]).catch(() => undefined);
    // launchd tears a job down asynchronously, and bootstrapping while the old
    // one is still going away fails with a bare "Bootstrap failed: 5: Input/
    // output error". Wait for the label to actually be gone.
    for (let i = 0; i < 50; i += 1) {
      const stillThere = await mode.launchctl(['print', mode.target]).then(
        () => true,
        () => false,
      );
      if (!stillThere) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      await mode.launchctl(['bootstrap', mode.domain, mode.plistPath]);
    } catch (err) {
      throw new ServiceRegistrationError(`launchctl bootstrap ${mode.domain}`, detail(err));
    }
    launchdJobJustBootstrapped = true;
    try {
      await mode.launchctl(['enable', mode.target]);
    } catch (err) {
      throw new ServiceRegistrationError(`launchctl enable ${mode.target}`, detail(err));
    }
    const notes = [
      ...otherDomainNotes,
      `launchd job ${SERVICE_LABEL} registered in domain ${mode.domain} (${mode.plistPath})`,
      'start-at-boot: RunAtLoad; always-restart: KeepAlive=true',
      mode.survivesLogout
        ? 'a system job running as this user: it starts at boot and runs through logout'
        : `NOTE: ${mode.domain} ends with your login session, so the host stops at logout and ` +
          'starts again at login. To make it run through logout, run: ' +
          `sudo cp ${agentPath} ${SYSTEM_PLIST_PATH} && sudo launchctl bootstrap system ${SYSTEM_PLIST_PATH}`,
    ];
    return { unitPath: mode.plistPath, notes };
  },
  async start(def) {
    const mode = await launchdMode(def);
    // `kickstart -k` kills the job's processes, which takes every running
    // chat's turn runner with it. Ask the host process alone to exit instead;
    // KeepAlive brings it back, and AbandonProcessGroup leaves its children.
    // A job register just bootstrapped has no chats to preserve: restart it with
    // -k rather than signalling a host that is still starting.
    const justBootstrapped = launchdJobJustBootstrapped;
    launchdJobJustBootstrapped = false;
    const state = justBootstrapped ? undefined : await launchdOps.runState(def);
    if (state?.running && state.pid !== undefined) {
      try {
        process.kill(state.pid, 'SIGTERM');
      } catch (err) {
        throw new ServiceRegistrationError(`signalling host pid ${state.pid}`, detail(err));
      }
      // launchd throttles a respawn after an exit (10s by default), which is
      // longer than the installer waits before judging the service dead — a
      // fresh install SIGTERMs the host launchd just started and then reports
      // "started but is not running". Wait for the replacement; if it is
      // being held back, a plain `kickstart` (no -k, so nothing is killed)
      // starts it now.
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const next = await launchdOps.runState(def);
        if (next.running && next.pid !== undefined && next.pid !== state.pid) return;
      }
      try {
        await mode.launchctl(['kickstart', mode.target]);
      } catch (err) {
        throw new ServiceRegistrationError('launchctl kickstart', detail(err));
      }
      return;
    }
    try {
      // Nothing is running, so there are no chats to preserve: -k also
      // restarts a job stuck in its spawn state after the first bootstrap,
      // which a plain kickstart leaves alone (the first-run smoke failed on this).
      await mode.launchctl(['kickstart', '-k', mode.target]);
    } catch (err) {
      throw new ServiceRegistrationError('launchctl kickstart', detail(err));
    }
  },
  async status(def) {
    const mode = await launchdMode(def);
    const { stdout } = await mode.launchctl(['print', mode.target]);
    return stdout;
  },
  async runState(def) {
    const mode = await launchdMode(def);
    let stdout: string;
    try {
      ({ stdout } = await mode.launchctl(['print', mode.target]));
    } catch (err) {
      return { running: false, detail: `launchctl print ${mode.target}: ${detail(err)}` };
    }
    const pid = /^\s*pid\s*=\s*(\d+)/m.exec(stdout)?.[1];
    const state = /^\s*state\s*=\s*(\S+)/m.exec(stdout)?.[1];
    // `last exit code` is launchd's record of the previous run: on a
    // crash-looping job it is the host's own exit status, which is the one
    // fact that says "this came up and died" rather than "this never started".
    const lastExit = /^\s*last exit code\s*=\s*(\S+)/m.exec(stdout)?.[1];
    const running = state === 'running' && pid !== undefined;
    return {
      running,
      ...(pid !== undefined ? { pid: Number(pid) } : {}),
      detail: `launchd state=${state ?? 'unknown'}${
        lastExit !== undefined ? `, last exit code=${lastExit}` : ''
      }`,
    };
  },
};

export const systemdOps: ServiceOps = {
  async register(def) {
    const unitPath = systemdUnitPath(def.home);
    mkdirSync(dirname(unitPath), { recursive: true });
    mkdirSync(join(def.home, '.patch', 'logs'), { recursive: true });
    // The unit carries this host's credentials (PATCH_INTERNAL_TOKEN, and
    // any voice/agent token passed at install), so it is owner-only. systemd
    // --user reads it as this same user.
    writeFileSync(unitPath, systemdUnit(def), { encoding: 'utf8', mode: 0o600 });
    chmodSync(unitPath, 0o600);
    if (def.secretEnv !== undefined && Object.keys(def.secretEnv).length > 0) {
      const secretsPath = systemdSecretsPath(def.home);
      writeFileSync(secretsPath, systemdSecretsFile(def.secretEnv), {
        encoding: 'utf8',
        mode: 0o600,
      });
      chmodSync(secretsPath, 0o600);
    }
    try {
      await run('systemctl', ['--user', 'daemon-reload']);
    } catch (err) {
      throw new ServiceRegistrationError('systemctl --user daemon-reload', detail(err));
    }
    try {
      await run('systemctl', ['--user', 'enable', SYSTEMD_UNIT]);
    } catch (err) {
      throw new ServiceRegistrationError(`systemctl --user enable ${SYSTEMD_UNIT}`, detail(err));
    }
    const notes = [
      `systemd user unit ${SYSTEMD_UNIT} registered at ${unitPath}`,
      'start-at-boot: WantedBy=default.target; always-restart: Restart=always',
    ];
    notes.push(await ensureLinger(def));
    return { unitPath, notes };
  },
  async start(def) {
    const legacyUnit = legacySystemdUnitPath(def.home);
    if (existsSync(legacyUnit)) {
      // The running host is the old unit, and so is this installer when it was
      // started by a self-update: stopping the old unit kills both. A transient
      // unit outlives that and finishes the swap — old unit off and gone, new
      // unit up (the two cannot overlap, they share the host's port).
      const swap = [
        `systemctl --user disable --now ${LEGACY_SYSTEMD_UNIT}`,
        `rm -f '${legacyUnit}'`,
        'systemctl --user daemon-reload',
        `systemctl --user restart ${SYSTEMD_UNIT}`,
      ].join(' && ');
      try {
        await run('systemd-run', ['--user', '--collect', '--quiet', '--wait', 'sh', '-c', swap]);
      } catch (err) {
        throw new ServiceRegistrationError(
          'systemd-run (swap patch-daemon → patch-host)',
          detail(err),
        );
      }
      return;
    }
    try {
      await run('systemctl', ['--user', 'restart', SYSTEMD_UNIT]);
    } catch (err) {
      throw new ServiceRegistrationError(`systemctl --user restart ${SYSTEMD_UNIT}`, detail(err));
    }
  },
  async status() {
    // `status` exits non-zero for an inactive unit, which is information, not a
    // failure of the call.
    try {
      const { stdout } = await run('systemctl', ['--user', 'status', SYSTEMD_UNIT]);
      return stdout;
    } catch (err) {
      return (err as { stdout?: string }).stdout ?? detail(err);
    }
  },
  async runState() {
    // One call, machine-readable: ActiveState/SubState say whether it is up,
    // MainPID identifies the instance (a changed pid between two probes is a
    // restart), NRestarts and Result are how a crash loop announces itself.
    const props = ['ActiveState', 'SubState', 'MainPID', 'NRestarts', 'Result', 'ExecMainStatus'];
    let stdout: string;
    try {
      ({ stdout } = await run('systemctl', [
        '--user',
        'show',
        SYSTEMD_UNIT,
        ...props.map((p) => `-p${p}`),
      ]));
    } catch (err) {
      return { running: false, detail: `systemctl --user show: ${detail(err)}` };
    }
    const read = (key: string): string | undefined =>
      new RegExp(`^${key}=(.*)$`, 'm').exec(stdout)?.[1];
    const pid = Number(read('MainPID') ?? '0');
    const running = read('ActiveState') === 'active' && pid > 0;
    return {
      running,
      ...(pid > 0 ? { pid } : {}),
      detail:
        `systemd ActiveState=${read('ActiveState') ?? 'unknown'} ` +
        `SubState=${read('SubState') ?? 'unknown'} Result=${read('Result') ?? 'unknown'} ` +
        `NRestarts=${read('NRestarts') ?? '0'} ExecMainStatus=${read('ExecMainStatus') ?? 'unknown'}`,
    };
  },
};

/**
 * Lingering is what makes a systemd user unit survive logout and come up at
 * boot without anyone logging in (spec/02: "It runs through logout"). Without
 * it the unit dies with the last session, so a host that cannot enable it
 * is told exactly which root command to run rather than being left with a
 * host that quietly disappears.
 */
async function ensureLinger(def: ServiceDefinition): Promise<string> {
  const user = def.env['USER'] ?? process.env['USER'] ?? String(def.uid);
  try {
    const { stdout } = await run('loginctl', ['show-user', user, '--property=Linger', '--value']);
    if (stdout.trim() === 'yes') return `lingering already enabled for ${user} (survives logout)`;
  } catch {
    // Fall through and try to enable it; the enable error is the one worth
    // reporting.
  }
  try {
    await run('loginctl', ['enable-linger', user]);
    return `lingering enabled for ${user} (survives logout, starts at boot)`;
  } catch (err) {
    throw new ServiceRegistrationError(
      `loginctl enable-linger ${user}`,
      `${detail(err)}\nRun \`sudo loginctl enable-linger ${user}\` and re-run the installer. ` +
        'Without lingering the host stops at logout instead of running through it.',
    );
  }
}

export function opsFor(manager: ServiceManager): ServiceOps {
  return manager === 'launchd' ? launchdOps : systemdOps;
}

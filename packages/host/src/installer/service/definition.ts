// What a host's service unit says: the launchd plist and the systemd unit text, and the
// definition an install registers.
//
// Two hard rules come out of spec/02 § Stack and § Runtime and installation:
//
//   * The service runs as the invoking user, under that user's HOME. Nothing
//     here is installed system-wide and nothing runs as root.
//   * The unit carries NO working directory. Every path the host keeps is
//     resolved from the user's HOME (`~/.patch/...`), so a working directory
//     would be a second, contradictory answer to "where does its state live".
//
// The unit runs `~/.patch/current/host.mjs`, never a versioned path, so an update
// does not change it and an unchanged job stays loaded (spec/02 § Updating).

import { join } from 'node:path';
import { SERVICE_LABEL, SYSTEMD_UNIT, type ServiceDefinition } from './ops.js';

/** The host's own program: whichever version `current` points at. */
export function hostProgramPath(patchHome: string): string {
  return join(patchHome, 'current', 'host.mjs');
}

/**
 * The PATH a service starts with. Constant: the host resolves the user's real PATH
 * itself once it is running (hostEnv.ts), so nothing about a login shell is frozen into a unit.
 */
export function servicePath(home: string): string {
  return `/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${join(home, '.local', 'bin')}`;
}

export function launchdPlistPath(home: string): string {
  return join(home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
}

export function systemdUnitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT);
}

/**
 * What the service runs. Without the flag, any process of this user can signal the host and
 * run code inside it through Node's debugger.
 */
export function serviceCommand(def: ServiceDefinition): string[] {
  return [def.nodePath, '--disable-sigusr1', def.programPath];
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * launchd job. `RunAtLoad` is start-at-boot; `KeepAlive=true`
 * is always-restart (whatever stopped it, including SIGTERM from another
 * process, it comes back; `launchctl bootout` still stops it). Deliberately NO `WorkingDirectory`.
 */
export function launchdPlist(def: ServiceDefinition, systemHost = false): string {
  const envEntries = Object.entries(def.env)
    .map(([k, v]) => `      <key>${xmlEscape(k)}</key><string>${xmlEscape(v)}</string>`)
    .join('\n');
  const args = serviceCommand(def)
    .map((arg) => `    <string>${xmlEscape(arg)}</string>`)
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
${args}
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
  return `[Unit]
Description=Patch daemon
Documentation=https://github.com/patch-hq/patch
After=network-online.target

[Service]
Type=simple
ExecStart=${serviceCommand(def).join(' ')}
${env}
Restart=always
RestartSec=5
OOMPolicy=continue
KillMode=process
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`;
}

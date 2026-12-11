// Node only: reads the machine it runs on.

import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';

/**
 * The name the person gave this computer (macOS Sharing → Computer Name), never
 * the network hostname (`WC-M-K0X7P0RV6C`). Elsewhere the pretty hostname, then
 * the plain one without its domain.
 */
export function machineName(
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8' }),
  platform: NodeJS.Platform = process.platform,
  host: string = hostname(),
): string {
  const tryRun = (cmd: string, args: string[]): string => {
    try {
      return run(cmd, args).trim();
    } catch {
      return '';
    }
  };
  const named =
    platform === 'darwin'
      ? tryRun('/usr/sbin/scutil', ['--get', 'ComputerName'])
      : platform === 'linux'
        ? tryRun('hostnamectl', ['--pretty'])
        : '';
  const chosen = named || host.replace(/\.local$/, '').split('.')[0] || host;
  // A managed Mac is often named after its serial; its model says more.
  if (platform === 'darwin' && looksLikeSerial(chosen)) {
    const model = /Model Name:\s*(.+)/
      .exec(tryRun('/usr/sbin/system_profiler', ['SPHardwareDataType']))?.[1]
      ?.trim();
    if (model) return model;
  }
  return chosen;
}

/** A machine serial (`WC-M-K0X7P0RV6C`) rather than a name someone chose. */
function looksLikeSerial(name: string): boolean {
  return /^(?=.*\d)(?=.*[A-Z])[A-Z0-9][A-Z0-9-]{7,}$/.test(name);
}

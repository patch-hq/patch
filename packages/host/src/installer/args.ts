export interface Args {
  code?: string;
  join?: string;
  serverUrl?: string;
  internalToken?: string;
  hostName?: string;
  nonInteractive: boolean;
  /** Re-run the post-activation tasks against the installed version, and nothing else. */
  postOnly: boolean;
  help: boolean;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv): Args {
  const args: Args = { nonInteractive: false, postOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = (): string => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--code') args.code = next();
    else if (a === '--join') args.join = next();
    else if (a === '--server') args.serverUrl = next();
    else if (a === '--internal-token') args.internalToken = next();
    else if (a === '--host-name') args.hostName = next();
    else if (a === '--non-interactive') args.nonInteractive = true;
    else if (a === '--post-only') args.postOnly = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (args.code === undefined && env['PATCH_PAIRING_CODE']) args.code = env['PATCH_PAIRING_CODE'];
  if (args.serverUrl === undefined && env['PATCH_SERVER_URL'])
    args.serverUrl = env['PATCH_SERVER_URL'];
  if (args.internalToken === undefined && env['PATCH_INTERNAL_TOKEN'])
    args.internalToken = env['PATCH_INTERNAL_TOKEN'];
  if (args.hostName === undefined && env['PATCH_HOST_NAME']) args.hostName = env['PATCH_HOST_NAME'];
  return args;
}

export const USAGE = `patch host installer

  ./install --server <url> [--code <pairing code>] [--internal-token <token>]
  ./install --post-only

  --server <url>            the patch server this host reports to
  --internal-token <token>  the server's voice-session secret (default: sent at pairing)
  --code <code>             the pairing code from a linked surface's Add host
  --join <code>             the code in an Add a computer or server command (same as --code,
                            and it reports progress; a relayed server is reached through its relay)
  --host-name <name>        what to call this host (default: the computer's own name)
  --non-interactive         never prompt; used when a surface runs the install
  --post-only               re-run the steps after an update (skill, CLI, sandbox, cleanup)
  -h, --help                this
`;

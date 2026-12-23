export interface Args {
  code?: string;
  serverUrl?: string;
  hostName?: string;
  nonInteractive: boolean;
  /** Re-run the post-activation tasks against the installed version, and nothing else. */
  postOnly: boolean;
  help: boolean;
}

export const CODE_IN_ARGS =
  'a pairing code is no longer taken on the command line, where other users of this machine can read it. ' +
  'Copy a fresh command from Add a computer or server and run it as it is.';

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
    // A code in an argument is readable by every user of the machine.
    if (a === '--code' || a === '--join') throw new Error(CODE_IN_ARGS);
    else if (a === '--server') args.serverUrl = next();
    else if (a === '--host-name') args.hostName = next();
    else if (a === '--non-interactive') args.nonInteractive = true;
    else if (a === '--post-only') args.postOnly = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  if (env['PATCH_PAIRING_CODE']) args.code = env['PATCH_PAIRING_CODE'];
  if (args.serverUrl === undefined && env['PATCH_SERVER_URL'])
    args.serverUrl = env['PATCH_SERVER_URL'];
  if (args.hostName === undefined && env['PATCH_HOST_NAME']) args.hostName = env['PATCH_HOST_NAME'];
  return args;
}

export const USAGE = `patch host installer

  ./install --server <url>
  ./install --post-only

  --server <url>            the patch server this host reports to
  --host-name <name>        what to call this host (default: the computer's own name)
  --non-interactive         never prompt; used when a surface runs the install
  --post-only               re-run the steps after an update (skill, CLI, sandbox, cleanup)
  -h, --help                this

  PATCH_JOIN_CODE           the code in an Add a computer or server command (reports progress; a
                            relayed server is reached through its relay)
  PATCH_PAIRING_CODE        a pairing code, without the progress report; asked for when neither is set
`;

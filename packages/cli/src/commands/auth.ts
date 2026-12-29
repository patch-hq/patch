// `patch auth *` — sign-in by approval and bootstrap.
//
// `login` asks the server for a sign-in request (no bearer needed, so it works
// with an expired credential), a signed-in surface approves it and shows a
// six-digit code, and typing that code here redeems a new credential.

import { Command } from 'commander';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { signInByApproval } from '../signin.js';
import type { CommonOpts } from './_common.js';
import { emitJson, emitText, run } from './_common.js';
import { credentialFilePath, identityFilePath, isThisMachine, loadConfig } from '../config.js';
import { ensureConfigDir, loadOrCreateIdentity, writeCredential } from '../auth.js';
import { RestClient } from '../transport/rest.js';
import { verifySurfaceCredential } from '@patch/auth';
import { askLocalServer } from '@patch/wire/local-server';

export function registerAuthCommands(program: Command): void {
  const auth = program.command('auth').description('Identity / pairing ops');

  auth
    .command('login')
    .description('Sign this terminal in by approving it from a signed-in surface')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        ensureConfigDir();

        const identity = loadOrCreateIdentity();
        const { serverUrl } = loadConfig();
        if (serverUrl.startsWith('http:') && !isThisMachine(serverUrl)) {
          process.stderr.write(
            `[patch] warning: ${serverUrl} is not encrypted: others on the network can read this terminal's credential and use it.\n`,
          );
        }
        const rest = new RestClient({ serverUrl, bearer: null });
        const out = await signInByApproval({
          rest,
          label: 'patch-cli',
          deviceId: identity.publicKey,
          now: () => Date.now(),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          onRequested: (r) => {
            if (!opts.json)
              emitText(
                `Approve "patch-cli" on a signed-in Patch surface (expires ${new Date(r.expiresAt).toISOString()}), then type the six-digit code it shows.`,
              );
          },
          readCode: async () => {
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            try {
              return await rl.question('Code: ');
            } finally {
              rl.close();
            }
          },
        });
        writeCredential(out.credential, serverUrl);
        if (opts.json)
          emitJson({ ok: true, surfaceId: out.surfaceId, credential: credentialFilePath() });
        else emitText(`signed in — surfaceId=${out.surfaceId}`);
      });
    });

  auth
    .command('bootstrap')
    .description('First-run: create account from a fresh keypair, mint a CLI surface JWT')
    .option('--server <url>', 'Override server URL (else config / PATCH_SERVER_URL)')
    .option('--label <label>', 'Surface label', 'patch-cli')
    .option(
      '--surface-kind <kind>',
      'Surface kind to mint (terminal | web | desktop | mobile | voice-device | web-dev | desktop-dev | mobile-dev)',
      'terminal',
    )
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts & { server?: string; label: string; surfaceKind: string }) => {
      await run(opts, async () => {
        ensureConfigDir();
        // 1. Generate or reuse identity.
        // Created only when there is none: a damaged key is an error, never overwritten.
        const kp = loadOrCreateIdentity();

        // 2. Bootstrap the account on the server.
        //
        // The SERVER owns the account keypair (it calls generateUserKeypair()
        // itself) and mints the first surface credential. This command
        // supplies THIS device's public key.
        const config = loadConfig();
        const serverUrl = opts.server ?? config.serverUrl;
        const localSecret = process.env['PATCH_LOCAL_SECRET']?.trim();
        if (!localSecret) {
          throw new Error(
            'A server’s account is made from the machine the server runs on. Run this there, with the server’s local secret: PATCH_LOCAL_SECRET="$(patch-server local-secret)" patch auth bootstrap',
          );
        }
        if (!isThisMachine(serverUrl)) {
          throw new Error(
            `${serverUrl} is not this machine. The account is made on the server's own machine, against its local address (--server http://127.0.0.1:<port>).`,
          );
        }
        // Over the server's own socket: what answers on its port may be another program (spec/10 § Local credentials).
        const serverHome = process.env['PATCH_SERVER_HOME'] ?? join(homedir(), '.patch-server');
        const dataDir = join(serverHome, 'data');
        const { status, json: resp } = await askLocalServer<{
          account: { accountId: string; userPublicKey: string; createdAt: number };
          credential: string;
          surfaceId: string;
          error?: string;
        }>(dataDir, '/api/auth/account', {
          headers: { 'x-patch-local-admin': localSecret },
          body: {
            clientType: 'surface-cli',
            devicePublicKey: kp.publicKey,
            deviceId: kp.publicKey,
            label: opts.label,
          },
        });
        if (status !== 200) throw new Error(`bootstrap: ${status} ${resp.error ?? ''}`.trimEnd());
        const jwt = resp.credential;

        // 3. Verify the credential the server gave us actually works, against
        // the account key the SERVER holds — not one we assumed.
        const claims = await verifySurfaceCredential(jwt, {
          userPublicKey: resp.account.userPublicKey,
        });
        const me = await askLocalServer(dataDir, '/api/auth/me', {
          headers: { authorization: `Bearer ${jwt}` },
        });
        if (me.status !== 200) {
          throw new Error(
            `bootstrap: the server rejected the credential it just issued (${me.status}).`,
          );
        }

        // 4. Persist, for the address that issued it. Nothing here shows that another address is the same server.
        writeCredential(jwt, serverUrl);
        if (new URL(serverUrl).origin !== new URL(config.serverUrl).origin) {
          process.stderr.write(
            `[patch] this sign-in is for ${serverUrl} alone, and this CLI is set up for ${config.serverUrl}: run \`patch auth login\` to sign in there too, or set serverUrl to ${serverUrl}.\n`,
          );
        }

        const out = {
          ok: true,
          // The SERVER's account id, not this device's public key — they are
          // different things, and reporting the device key here made bootstrap
          // print an "accountId" that matched nothing on the server.
          accountId: resp.account.accountId,
          surfaceId: claims.surface_id,
          expiresAt: claims.exp,
          identity: identityFilePath(),
          credential: credentialFilePath(),
          serverUrl,
          bootstrapped: true,
        };
        if (opts.json) emitJson(out);
        else
          emitText(
            `bootstrapped accountId=${out.accountId} surfaceId=${out.surfaceId} server=${serverUrl}`,
          );
      });
    });
}

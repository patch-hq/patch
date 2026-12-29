// Run by the server's installer, as whoever installs: lets the Chromium that draws Pad
// pictures for the user whose HOME this is given start its sandbox.

import { provisionChromiumSandbox, SandboxProvisionError } from '@patch/wire/user-namespaces';

try {
  console.log(`chromium sandbox: ${await provisionChromiumSandbox(process.env)}`);
} catch (err) {
  if (!(err instanceof SandboxProvisionError)) throw err;
  console.error([err.message, ...err.remedy].join('\n'));
  process.exit(1);
}

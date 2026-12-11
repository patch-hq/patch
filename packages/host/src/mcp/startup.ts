import { readFileSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as contract from '../control/contract/index.js';
import { buildPatchToolsServer } from './assembly.js';
import { routeRequest } from './transport.js';

/** The tool names after `--omit-tools=` in the server's arguments; none when absent. */
export function parseOmitToolsArg(argv: readonly string[]): string[] {
  const arg = argv.find((a) => a.startsWith('--omit-tools='));
  return (arg?.slice('--omit-tools='.length) ?? '').split(',').filter((n) => n.length > 0);
}

/** The host's answer to `GET /internal/tool-prompts`: tool name → description; anything else is a bug to surface. */
export function parseToolPromptOverrides(parsed: unknown): Record<string, string> {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('patch-tools-server: the host sent tool prompts that are not an object');
  }
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== 'string') {
      throw new Error(`patch-tools-server: the host's tool prompt for ${k} is not a string`);
    }
  }
  return parsed as Record<string, string>;
}

export async function runPatchToolsServerStdio(): Promise<void> {
  const chatId = process.env['PATCH_CHAT_ID'];
  const hostSocketPath = process.env['PATCH_HOST_SOCKET'] ?? process.env['PATCH_DAEMON_SOCKET'];
  const localKey = process.env['PATCH_DAEMON_LOCAL_KEY'];
  // This process outlives a host restart and the host mints a new key on every
  // start, so the launch-time env value goes stale; the file is re-read on each call.
  const localKeyFile = process.env['PATCH_DAEMON_LOCAL_KEY_FILE'];
  // Unset for a turn on the chat's active branch, which has no send-back to make.
  const branchId = process.env['PATCH_BRANCH_ID'];
  if (!chatId || chatId.length === 0) {
    throw new Error('patch-tools-server: PATCH_CHAT_ID env var missing (NO FALLBACK)');
  }
  if (!hostSocketPath || hostSocketPath.length === 0) {
    throw new Error('patch-tools-server: PATCH_HOST_SOCKET env var missing (NO FALLBACK)');
  }
  // The host always sets this for the children it starts. Missing it means
  // this process was not started by a host, and every call it makes would be
  // refused anyway — so it fails here, where the reason is legible.
  if (!localKey || localKey.length === 0) {
    throw new Error('patch-tools-server: PATCH_DAEMON_LOCAL_KEY env var missing (NO FALLBACK)');
  }
  const currentKey = (): string =>
    localKeyFile && localKeyFile.length > 0 ? readFileSync(localKeyFile, 'utf8').trim() : localKey;
  const toolPromptOverrides = parseToolPromptOverrides(
    await routeRequest(hostSocketPath, currentKey(), contract.toolPrompts, {}),
  );
  // A host with no browser component refuses this (503); that must not stop
  // every other tool from starting, so it is logged and read as "no tabs".
  let tabs: unknown[] = [];
  try {
    ({ tabs } = await routeRequest(hostSocketPath, currentKey(), contract.browserTabs, {}));
  } catch (err) {
    console.error(`patch-tools-server: could not list browser tabs: ${(err as Error).message}`);
  }
  const server = buildPatchToolsServer({
    hostSocketPath,
    chatId,
    toolPromptOverrides,
    browserTabsOpen: tabs.length > 0,
    omitTools: parseOmitToolsArg(process.argv.slice(2)),
    localKey:
      localKeyFile && localKeyFile.length > 0
        ? () => {
            const key = readFileSync(localKeyFile, 'utf8').trim();
            if (key.length === 0) {
              throw new Error(`patch-tools-server: ${localKeyFile} is empty (NO FALLBACK)`);
            }
            return key;
          }
        : localKey,
    ...(branchId && branchId.length > 0 ? { branchId } : {}),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Reading what an MCP server offers without keeping it: connect, list its
// tools, close. For servers Settings shows but the voice does not use (Claude
// Code's, and a remote server of Patch's own that is waiting for a sign-in),
// so no child or connection outlives the read.

import type { McpServerConfig, McpServerTools } from '@patch/wire';
import { failedReading } from './audio/voiceTools.js';
import { connectMcpClient } from './mcpClient.js';

const PROBE_TIMEOUT_MS = 20_000;

/** The server's tools, or why not (`needsAuth` for a remote server that answered 401 with no credential held). */
export async function probeMcpTools(spec: McpServerConfig): Promise<McpServerTools> {
  try {
    const client = await connectMcpClient(spec, { timeoutMs: PROBE_TIMEOUT_MS });
    try {
      const tools: { name: string; description: string }[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, {
          timeout: PROBE_TIMEOUT_MS,
        });
        tools.push(...page.tools.map((t) => ({ name: t.name, description: t.description ?? '' })));
        cursor = page.nextCursor;
      } while (cursor);
      return { tools };
    } finally {
      await client.close().catch(() => undefined);
    }
  } catch (err) {
    return failedReading(spec, err);
  }
}

/** Run `fn` over `items`, at most `limit` at a time. */
export async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

// A small job (`SdkRunOptions.inferenceProfile`) as Codex runs it.

import type { RpcObject } from './codexClient.js';
import type { SdkRunOptions } from './sdkBackend.js';

/** None of the folder's settings, and Codex's read-only sandbox, where what would leave it is declined. */
export const CODEX_SMALL_JOB = {
  settingSources: [],
  permissionMode: 'plan',
} satisfies Partial<SdkRunOptions>;

/**
 * What its thread is started with. No environment leaves Codex without a shell, `apply_patch` or
 * `view_image`; its other tools go feature by feature, and the account's own MCP servers by name, since
 * a thread's settings add to the account's and cannot empty them.
 */
export async function codexSmallJobThread(
  client: { request(method: string, params: RpcObject): Promise<RpcObject> },
  profile: SdkRunOptions['inferenceProfile'],
): Promise<{ environments: []; config: RpcObject }> {
  const { config } = await client.request('config/read', {});
  return {
    environments: [],
    config: {
      features: {
        shell_tool: false,
        multi_agent: false,
        apps: false,
        plugins: false,
        goals: false,
        image_generation: false,
      },
      orchestrator: { skills: { enabled: false } },
      web_search: profile === 'research' ? 'live' : 'disabled',
      mcp_servers: Object.fromEntries(
        Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
      ),
    },
  };
}

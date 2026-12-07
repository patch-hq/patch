// The MCP servers and tool groups this host wires into its chats and its voice, and the
// harness config the daemon reads. The values live in HostSettings; this applies a change.

import type { McpServerTools } from '@patch/wire';
import type { Logger } from 'pino';
import { VoiceToolbox } from './audio/voiceTools.js';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import { enabledMcpServers } from './mcpServers.js';
import type { SecretsStore } from './secrets.js';
import { getPatchToolsPrompt } from './toolsPrompt.js';

export interface HarnessDeps {
  logger: Logger;
  settings: HostSettings;
  secrets: Pick<SecretsStore, 'get'>;
  daemon: () => Pick<Daemon, 'setHarnessConfig'>;
  /** The host's description changed. */
  announce: () => void;
}

export function createHarness(deps: HarnessDeps) {
  const { logger, settings } = deps;
  let mcpTools: Record<string, McpServerTools> = {};
  let claudeMdOffLogged = false;

  const toolbox = new VoiceToolbox({
    logger,
    servers: () => settings.harnessMcpServers,
    groupsOff: () => settings.voiceToolGroupsOff,
    secrets: (key) => deps.secrets.get(key),
    onListed: (listed) => {
      const next = { ...mcpTools, ...listed };
      if (JSON.stringify(next) === JSON.stringify(mcpTools)) return;
      mcpTools = next;
      deps.announce();
    },
  });

  return {
    toolbox,
    /** What each MCP server offered when last read, for Settings. */
    mcpTools: (): Record<string, McpServerTools> => mcpTools,
    /** Read every server turned on for the voice again, and drop what is no longer configured. */
    async refreshMcpTools(): Promise<void> {
      const live = new Set(settings.harnessMcpServers.map((s) => s.name));
      mcpTools = Object.fromEntries(Object.entries(mcpTools).filter(([name]) => live.has(name)));
      await toolbox.describeAll();
      deps.announce();
    },
    /** Push the harness fields from the settings into the daemon; called after any of them changes. */
    apply(): void {
      deps.daemon().setHarnessConfig({
        systemPrompt: settings.harnessSystemPrompt,
        toolsPrompt: settings.harnessToolsPrompt ?? getPatchToolsPrompt(),
        skills: settings.harnessSkills,
        memoryEnabled: settings.harnessMemoryEnabled,
        mcpServers: enabledMcpServers(settings.harnessMcpServers),
        patchMcpEnabled: settings.patchMcpEnabled,
        agentToolGroupsOff: settings.agentToolGroupsOff,
      });
    },
    /** The shipped Manager CLAUDE.md always loads; a `false` for it is ignored, said once. */
    ignoreClaudeMdOff(source: 'host.json' | 'host.settings'): void {
      if (claudeMdOffLogged) return;
      claudeMdOffLogged = true;
      logger.warn(
        { source },
        'harnessClaudeMdEnabled: false ignored — the shipped special-thread CLAUDE.md always loads now',
      );
    },
    close: (): Promise<void> => toolbox.close(),
  };
}
export type Harness = ReturnType<typeof createHarness>;

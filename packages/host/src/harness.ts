// The MCP servers and tool groups this host wires into its chats and its voice, and the
// harness config the daemon reads. The values live in HostSettings; this applies a change.

import { groupsInUse, type McpServerConfig, type McpServerTools } from '@patch/wire';
import type { Logger } from 'pino';
import { VoiceToolbox } from './audio/voiceTools.js';
import type { Daemon } from './chatRunner.js';
import type { HostSettings } from './hostSettings.js';
import { ClaudeMcp } from './claudeMcp/index.js';
import { claudePaths, type ClaudePaths } from './claudeMcp/read.js';
import type { FolderTrust } from './folderTrust.js';
import type { HostStateStore } from './hostState.js';
import {
  mcpConnectionKey,
  mcpCredentialHeld,
  setMcpRejectionListener,
  setMcpRejectionStore,
} from './mcpClient.js';
import { mapLimit, probeMcpTools } from './mcpProbe.js';
import { enabledMcpServers } from './mcpServers.js';

/** How many servers are read at once: each can start a child. */
const PROBE_CONCURRENCY = 4;

export interface HarnessDeps {
  logger: Logger;
  settings: HostSettings;
  hostState: Pick<HostStateStore, 'get' | 'update'>;
  folderTrust: Pick<FolderTrust, 'isTrusted' | 'onChange'>;
  /** Where Claude Code keeps its config; the environment's by default. */
  claudePaths?: ClaudePaths;
  daemon: () => Pick<Daemon, 'setHarnessConfig' | 'mcpServersChanged'>;
  /** The host's description changed. */
  announce: () => void;
  /** Where refused MCP credentials are kept across restarts. */
  rejectionsPath: string;
  /** A server refused its credentials: told once, until a new credential is refused again. */
  onMcpRejected: (message: string) => void;
}

export function createHarness(deps: HarnessDeps) {
  const { logger, settings } = deps;
  let mcpTools: Record<string, McpServerTools> = {};

  setMcpRejectionStore(deps.rejectionsPath);
  setMcpRejectionListener((_spec, message) => deps.onMcpRejected(message));

  const toolbox = new VoiceToolbox({
    logger,
    servers: () => settings.harnessMcpServers,
    groupsOff: () => groupsInUse(settings.voiceToolGroupsOff, settings.experimentalScreens),
    onListed: (listed) => {
      const next = { ...mcpTools, ...listed };
      if (JSON.stringify(next) === JSON.stringify(mcpTools)) return;
      mcpTools = next;
      deps.announce();
    },
  });

  const claudeMcp = new ClaudeMcp({
    paths: deps.claudePaths ?? claudePaths(),
    logger,
    trusted: (folder) => deps.folderTrust.isTrusted(folder),
    off: () => deps.hostState.get().claudeMcpOff ?? [],
    setOff: (names) => deps.hostState.update({ claudeMcpOff: names }),
    patchNames: () => new Set(settings.harnessMcpServers.map((s) => s.name)),
    readings: () => mcpTools,
    announce: () => {
      deps.daemon().mcpServersChanged();
      deps.announce();
      void readOnce(false).then(deps.announce);
    },
  });

  // A folder trusted or untrusted changes which `.mcp.json` files are read.
  deps.folderTrust.onChange(() => claudeMcp.refresh());

  /** Servers Settings shows that the voice does not read: Claude Code's, and a remote one of Patch's waiting on a sign-in. */
  const probed = new Map<string, McpServerTools>();
  async function readOnce(all: boolean): Promise<void> {
    const specs: McpServerConfig[] = [
      ...claudeMcp.readable(),
      ...settings.harnessMcpServers.filter(
        (s) => !s.voice && 'url' in s && !mcpCredentialHeld(s.url),
      ),
    ];
    const todo = specs.filter((s) => all || !probed.has(mcpConnectionKey(s)));
    if (todo.length === 0) return;
    await mapLimit(todo, PROBE_CONCURRENCY, async (s) => {
      const reading = await probeMcpTools(s);
      probed.set(mcpConnectionKey(s), reading);
      mcpTools = { ...mcpTools, [s.name]: reading };
    });
  }

  return {
    toolbox,
    claudeMcp,
    /** What each MCP server offered when last read, for Settings. */
    mcpTools: (): Record<string, McpServerTools> => mcpTools,
    /** Read every server again, and drop what is no longer listed. */
    async refreshMcpTools(): Promise<void> {
      const live = new Set([
        ...settings.harnessMcpServers.map((s) => s.name),
        ...claudeMcp.entries().map((e) => e.name),
      ]);
      mcpTools = Object.fromEntries(Object.entries(mcpTools).filter(([name]) => live.has(name)));
      probed.clear();
      await Promise.all([toolbox.describeAll(), readOnce(true)]);
      deps.announce();
    },
    /** Push the harness fields from the settings into the daemon; called after any of them changes. */
    apply(): void {
      deps.daemon().setHarnessConfig({
        skills: settings.harnessSkills,
        memoryEnabled: settings.harnessMemoryEnabled,
        mcpServers: enabledMcpServers(settings.harnessMcpServers),
        patchMcpEnabled: settings.patchMcpEnabled,
        agentToolGroupsOff: settings.agentToolGroupsOff,
      });
    },
    close(): Promise<void> {
      setMcpRejectionListener(undefined);
      return toolbox.close();
    },
  };
}
export type Harness = ReturnType<typeof createHarness>;

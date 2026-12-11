// What a host from before the account shared its MCP servers and Claude Code
// settings gives the account, once (`host.handoff`, spec/01 § Settings). A host
// installed since has nothing of its own to give and only marks itself done.
//
// It also gives the account the bearer tokens of its remote MCP servers. They
// were entries of this host's `secrets.json`, named by each server's
// `tokenSecret` (kept in the host state as `mcpTokenSecrets` when it was read).
// Once sent the file is deleted: the account holds the tokens now.

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import { readClaudeSettingsJson } from './claudeSettings.js';
import type { HostStateStore } from './hostState.js';

export function handOffToAccount(d: {
  hostId: string;
  patchHome: string;
  claudeHome: string;
  logger: Pick<Logger, 'warn' | 'error'>;
  store: Pick<HostStateStore, 'get' | 'update'>;
  send: (event: WireEvent) => void;
}): void {
  const state = d.store.get();
  const named = Object.entries(state.mcpTokenSecrets ?? {});
  if (state.handedOff === true && named.length === 0) return;
  const file = join(d.patchHome, 'secrets.json');
  let held: Record<string, unknown> = {};
  try {
    held = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      d.logger.error(
        { err, file },
        "handoff: this host's secrets.json cannot be read; nothing handed over",
      );
      return;
    }
  }
  const mcpTokens: Record<string, string> = {};
  for (const [url, name] of named) {
    const value = held[name];
    if (typeof value === 'string' && value !== '') mcpTokens[url] = value;
    else
      d.logger.warn({ url, name }, 'handoff: an MCP server named a secret this host does not hold');
  }
  const servers = state.handedOff === true ? undefined : state.harnessMcpServers;
  if (servers !== undefined || Object.keys(mcpTokens).length > 0) {
    d.send({
      type: 'host.handoff',
      hostId: d.hostId,
      ...(servers !== undefined
        ? { harnessMcpServers: servers, claudeSettingsJson: readClaudeSettingsJson(d.claudeHome) }
        : {}),
      ...(Object.keys(mcpTokens).length > 0 ? { mcpTokens } : {}),
    });
  }
  d.store.update({ handedOff: true, mcpTokenSecrets: {} });
  rmSync(file, { force: true });
}

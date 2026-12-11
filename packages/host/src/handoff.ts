// What a host from before the account shared its MCP servers and Claude Code
// settings gives the account, once (`host.handoff`, spec/01 § Settings). A host
// installed since has nothing of its own to give and only marks itself done.

import type { WireEvent } from '@patch/wire';
import { readClaudeSettingsJson } from './claudeSettings.js';
import type { HostStateStore } from './hostState.js';

export function handOffToAccount(d: {
  hostId: string;
  claudeHome: string;
  store: Pick<HostStateStore, 'get' | 'update'>;
  send: (event: WireEvent) => void;
}): void {
  const state = d.store.get();
  if (state.handedOff === true) return;
  if (state.harnessMcpServers !== undefined) {
    d.send({
      type: 'host.handoff',
      hostId: d.hostId,
      harnessMcpServers: state.harnessMcpServers,
      claudeSettingsJson: readClaudeSettingsJson(d.claudeHome),
    });
  }
  d.store.update({ handedOff: true });
}

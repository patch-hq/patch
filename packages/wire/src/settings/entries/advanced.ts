// Advanced: provider settings, hooks, computer use and the agent's identity.

import { ownSettingsGroups } from '../../providers.js';
import { custom, prompt, text, toggle } from '../define.js';

export const ADVANCED_ENTRIES = {
  'provider-own-settings': custom({
    label: 'Provider settings',
    rows: (s) => ownSettingsGroups(s.acpAgents).flatMap((g) => g.settings.map((o) => o.label)),
  }),
  'prompt:agent.tools-guidance': prompt({
    promptId: 'agent.tools-guidance',
    title: 'Patch tools guidance',
    emptyLabel: "Off: agents get no guidance on Patch's tools.",
  }),
  'prompt:agent.system-prompt': prompt({
    promptId: 'agent.system-prompt',
    title: 'System prompt',
    emptyLabel: "Claude Code's own system prompt.",
  }),
  'claude-settings-json': custom({ label: 'Claude Code settings.json' }),

  'hooks-list': custom({ label: 'Hooks' }),

  'connected-apps': custom({ label: 'Connected apps', platforms: ['web'] }),

  'computer-hosts': custom({ label: 'Computer use', rows: ['Screen control', 'Agent browser'] }),

  'identity-name': text({ path: 'agentIdentity.name', label: 'Name' }),
  'identity-description': text({
    path: 'agentIdentity.description',
    label: 'Description',
    multiline: true,
  }),
  'identity-operator': text({ path: 'agentIdentity.operator', label: 'Operator' }),
  'identity-contact': text({ path: 'agentIdentity.contact', label: 'Operator contact' }),
  'identity-enabled': toggle({ path: 'agentIdentity.enabled', label: 'Use agent identity' }),
  'identity-status': custom({ label: 'Status' }),
  'identity-cloudflare': custom({ label: 'Register with Cloudflare' }),
} as const;

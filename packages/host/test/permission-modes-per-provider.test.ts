// The mode a new chat starts in is its provider's, as the account set it (spec/10 § Agent access).

import { describe, expect, it } from 'vitest';
import { ChatPermissionMode } from '../src/permissionMode.js';

const CLAUDE = 'claude-sonnet-4-5';
const CODEX = 'openai/gpt-5';
const modes = (hostDefault: 'default' | 'bypassPermissions' = 'default') =>
  new ChatPermissionMode({ opts: { permissionModeDefault: hostDefault } } as never);

describe('the mode a new chat starts in', () => {
  it('is the provider’s own', () => {
    const m = modes();
    m.setModes({ claude: 'acceptEdits', codex: 'bypassPermissions' });
    expect(m.defaultFor(CLAUDE)).toBe('acceptEdits');
    expect(m.defaultFor(CODEX)).toBe('bypassPermissions');
  });

  it('is auto for a provider with none set, and Ask first where it has no auto', () => {
    const m = modes();
    m.setModes({ codex: 'bypassPermissions' });
    expect(m.defaultFor(CLAUDE)).toBe('auto');
    m.setModes({ claude: 'bypassPermissions' });
    expect(m.defaultFor(CODEX)).toBe('default');
  });

  it('is the host-wide default while the account has set none', () => {
    expect(modes('bypassPermissions').defaultFor(CLAUDE)).toBe('bypassPermissions');
  });
});

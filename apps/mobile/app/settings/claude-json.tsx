// The account's Claude Code settings.json (Settings → Provider settings → Edit).

import React from 'react';
import { ClaudeSettingsEditor } from '../../src/components/settings/ClaudeSettingsSection';

export default function ClaudeJsonScreen(): React.ReactElement {
  return <ClaudeSettingsEditor />;
}

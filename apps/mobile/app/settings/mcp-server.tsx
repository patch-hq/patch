// One MCP server, to add (no `name`) or edit (Settings → Tools).

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { McpServerEditor } from '../../src/components/settings/mcp/McpServerEditor';

export default function McpServerScreen(): React.ReactElement {
  const { name } = useLocalSearchParams<{ name?: string }>();
  return <McpServerEditor name={name ? name : null} />;
}

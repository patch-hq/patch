// One Claude Code memory (Settings → Memories → a memory).

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { MemoryDetail } from '../../src/components/settings/MemoriesSection';

export default function MemoryScreen(): React.ReactElement {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!id) throw new Error('Memory opened without an id');
  return <MemoryDetail id={id} />;
}

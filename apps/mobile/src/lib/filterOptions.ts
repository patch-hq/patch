// What a lifecycle screen's choice filters offer and what a chip calls a value:
// the wire table's fixed options, plus the install's projects and hosts.
import React from 'react';
import { FILTER_OPTIONS, folderName, type FilterKey } from '@patch/wire';
import { hostNameOf, usePresenceStore } from '../stores/presenceStore';
import { useChatFolders } from './chatFolders';

export interface Option {
  id: string;
  label: string;
}

export function useOptionLabel(): (key: FilterKey, id: string) => string {
  const hosts = usePresenceStore((s) => s.hosts);
  return (key, id) => {
    if (key === 'folders') return folderName(id);
    if (key === 'hostIds') return hostNameOf(hosts[id], id);
    return FILTER_OPTIONS[key]?.find((o) => o.id === id)?.label ?? id;
  };
}

export function useChoiceOptions(key: FilterKey): readonly Option[] {
  const folders = useChatFolders();
  const hosts = usePresenceStore((s) => s.hosts);
  return React.useMemo(() => {
    if (key === 'folders') {
      return [...new Set((folders ?? []).map((f) => f.folder))]
        .sort((a, b) => folderName(a).localeCompare(folderName(b)))
        .map((id) => ({ id, label: folderName(id) }));
    }
    if (key === 'hostIds') {
      return Object.keys(hosts).map((id) => ({ id, label: hostNameOf(hosts[id], id) }));
    }
    return FILTER_OPTIONS[key] ?? [];
  }, [key, folders, hosts]);
}

// What a lifecycle screen's choice filters offer and what a chip calls a value:
// the wire table's fixed options, plus the install's projects, hosts and jobs.
import { hostNameOf, usePresenceStore } from '@patch/client';
import React from 'react';
import { FILTER_OPTIONS, folderName, type FilterKey } from '@patch/wire';
import { useChatFolders } from './chatFolders';
import { useJobs } from './useJobs';

export interface Option {
  id: string;
  label: string;
}

/** The automation options after `any` and `none`: every job, by name. */
function useJobOptions(): Option[] {
  const { jobs } = useJobs();
  return React.useMemo(
    () =>
      (jobs ?? [])
        .map((j) => ({ id: String(j['id']), label: String(j['name']) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [jobs],
  );
}

export function useOptionLabel(): (key: FilterKey, id: string) => string | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const jobs = useJobOptions();
  return (key, id) => {
    if (key === 'folders') return folderName(id);
    if (key === 'hostIds') return hostNameOf(hosts[id]);
    const options =
      key === 'automation' ? [...(FILTER_OPTIONS.automation ?? []), ...jobs] : FILTER_OPTIONS[key];
    return options?.find((o) => o.id === id)?.label ?? id;
  };
}

export function useChoiceOptions(key: FilterKey): readonly Option[] {
  const folders = useChatFolders();
  const hosts = usePresenceStore((s) => s.hosts);
  const jobs = useJobOptions();
  return React.useMemo(() => {
    if (key === 'folders') {
      return [...new Set((folders ?? []).map((f) => f.folder))]
        .sort((a, b) => folderName(a).localeCompare(folderName(b)))
        .map((id) => ({ id, label: folderName(id) }));
    }
    if (key === 'hostIds') {
      return Object.keys(hosts).flatMap((id) => {
        const label = hostNameOf(hosts[id]);
        return label === null ? [] : [{ id, label }];
      });
    }
    if (key === 'automation') return [...(FILTER_OPTIONS.automation ?? []), ...jobs];
    return FILTER_OPTIONS[key] ?? [];
  }, [key, folders, hosts, jobs]);
}

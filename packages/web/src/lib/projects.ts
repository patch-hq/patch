// The projects (folders) of every host, as this device last had them listed.
import { projectsCopy } from '@patch/client';
import { useRefreshWhenUp } from './useRefreshWhenUp.js';

export function useProjects() {
  const copy = projectsCopy();
  useRefreshWhenUp(copy);
  return copy.use((c) => c.value);
}

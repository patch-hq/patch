// What a test asks of the phone's tabs: which files a subject has open, and a clean slate between tests.

import { useNavStore, useTabsStore, subjectKey, type FileRef, type Subject } from '@patch/client';

export const FILES_SUBJECT: Subject = { kind: 'files' };

export function resetTabs(): void {
  useTabsStore.setState({ workspaces: [] });
  useNavStore.getState()._reset();
}

/** The files open under `subject`, in tab order. */
export function openFiles(subject: Subject): FileRef[] {
  const w = useTabsStore.getState().workspaces.find((x) => x.id === subjectKey(subject));
  return (w?.tabs.slice(1) ?? []).map((t) => t.ref as FileRef);
}

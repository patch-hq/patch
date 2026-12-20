// The task a draft was started from (spec/14 § Tasks view): only while the
// switch is on, and only if the task is still open.
import { useExperimental } from '../../stores/preferencesStore.js';
import { useTasksStore } from '@patch/client';
import { useDraftTaskStore } from '../../stores/draftTaskStore.js';

export function useChosenTask(draftId: string) {
  const tasksOn = useExperimental('experimentalTasks');
  const draftTaskId = useDraftTaskStore((s) => s.draftTask[draftId]);
  return useTasksStore((s) => (tasksOn ? s.tasks.find((t) => t.id === draftTaskId) : undefined));
}

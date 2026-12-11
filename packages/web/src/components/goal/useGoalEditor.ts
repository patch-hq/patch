import { useReducer, type Dispatch } from 'react';
import {
  goalEditorFrom,
  goalEditorReduce,
  strictnessFromSetting,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalSetInput,
  type GoalSetView,
} from '@patch/wire';
import { uuidV4 } from '../../lib/deviceId.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';

export { uuidV4 as newId };

/** The editor's state: the chat's existing goals, or one empty prose goal at the account's default judge. */
export function useGoalEditor(
  source: GoalSetInput | GoalSetView | null,
  text?: string,
): [GoalEditorState, Dispatch<GoalEditorAction>] {
  const stringency = usePreferencesStore((s) => s.preferences.goalStringency);
  return useReducer(goalEditorReduce, undefined, () =>
    goalEditorFrom(source, {
      id: uuidV4(),
      strictness: strictnessFromSetting(stringency),
      ...(text !== undefined ? { text } : {}),
    }),
  );
}

import { useReducer, type Dispatch } from 'react';
import {
  goalEditorFrom,
  goalEditorReduce,
  type GoalEditorAction,
  type GoalEditorState,
  type GoalSetInput,
  type GoalSetView,
} from '@patch/wire';
import { uuidV4 } from '../../lib/deviceId.js';

export { uuidV4 as newId };

/** The editor's state: the chat's existing goals, or one empty goal. */
export function useGoalEditor(
  source: GoalSetInput | GoalSetView | null,
  text?: string,
): [GoalEditorState, Dispatch<GoalEditorAction>] {
  return useReducer(goalEditorReduce, undefined, () =>
    goalEditorFrom(source, {
      id: uuidV4(),
      ...(text !== undefined ? { title: text } : {}),
    }),
  );
}

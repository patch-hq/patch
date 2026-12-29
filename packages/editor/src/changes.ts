import { getChunks, unifiedMergeView } from '@codemirror/merge';
import type { EditorState, Extension } from '@codemirror/state';

export const UNDO_LABEL = 'Undo change';

/**
 * The text against `original`, each changed chunk with one control that reverts it to `original`. `onlyChanges`
 * folds the rest away, but for a few lines around each.
 */
export function changeView(original: string, readOnly: boolean, onlyChanges: boolean): Extension {
  return unifiedMergeView({
    original,
    ...(onlyChanges ? { collapseUnchanged: {} } : {}),
    gutter: true,
    highlightChanges: false,
    syntaxHighlightDeletions: true,
    mergeControls: (type, action) => {
      if (type === 'accept' || readOnly) return document.createElement('span');
      const button = document.createElement('button');
      button.textContent = UNDO_LABEL;
      button.className = 'cm-undo-change';
      button.onmousedown = action;
      return button;
    },
  });
}

/** How many changed chunks the state shows against its baseline; 0 with none. */
export const chunkCount = (state: EditorState): number => getChunks(state)?.chunks.length ?? 0;

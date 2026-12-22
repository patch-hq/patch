import type { JSX } from 'react';
import { FileEditor } from './FileEditor.js';
import { FilePathBar } from './FilePathBar.js';
import { FilePreview, isPreviewable } from './FilePreview.js';

export interface FileTabProps {
  hostId: string;
  path: string;
  line: string | undefined;
  tabId: string;
  focused: boolean;
}

/** A file as a pane tab: its path, then the editor (or a preview for an image or PDF). */
export function FileTab({ hostId, path, line, tabId, focused }: FileTabProps): JSX.Element {
  return (
    <div className="fx-content" data-testid="file-tab">
      <FilePathBar hostId={hostId} path={path} />
      {isPreviewable(path) ? (
        <FilePreview hostId={hostId} path={path} />
      ) : (
        <FileEditor
          hostId={hostId}
          path={path}
          line={line === undefined ? undefined : Number(line)}
          tabId={tabId}
          focused={focused}
        />
      )}
    </div>
  );
}

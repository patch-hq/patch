import type { JSX } from 'react';
import { SquarePen } from 'lucide-react';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../../../stores/uiStore.js';
import { openDiffForFile } from '../../../lib/openDiff.js';
import { ToolDisclosure } from '../../../components/ToolDisclosure.js';

// File-edit tool-call row: a click-to-open-editor summary plus a chevron that toggles the inline diff preview.
export function EditToolCall({
  chatId,
  filePath,
  oldStr,
  newStr,
  summary,
  time,
}: {
  chatId: string;
  filePath: string;
  oldStr: string;
  newStr: string;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-edit"
      state="done"
      summary={summary}
      source="Files"
      time={time}
      attrs={{ 'data-edit': 'true' }}
      detail={
        <>
          <div className="diff-head">
            <span className="diff-path">{filePath}</span>
            <button
              type="button"
              className="diff-open-btn"
              data-testid="tool-call-open-diff"
              onClick={() => {
                void openDiffForFile(chatId, filePath).catch((err) => {
                  useUiStore
                    .getState()
                    .pushError(errorCopy.title('editorFailed'), { detail: (err as Error).message });
                });
              }}
            >
              <SquarePen size={14} aria-hidden />
              Open in editor
            </button>
          </div>
          <InlineDiff filePath={filePath} oldStr={oldStr} newStr={newStr} />
        </>
      }
    />
  );
}

// Inline read-only unified diff for a file-edit tool.
function InlineDiff({
  filePath,
  oldStr,
  newStr,
}: {
  filePath: string;
  oldStr: string;
  newStr: string;
}): JSX.Element {
  const oldLines = oldStr === '' ? [] : oldStr.replace(/\n$/, '').split('\n');
  const newLines = newStr === '' ? [] : newStr.replace(/\n$/, '').split('\n');
  return (
    <pre className="diff" data-testid="inline-diff" data-path={filePath}>
      {oldLines.map((line, i) => (
        <div className="diff-line diff-del" data-testid="diff-del-line" key={`del-${i}`}>
          <span className="diff-sign" aria-hidden>
            −
          </span>
          {line}
        </div>
      ))}
      {newLines.map((line, i) => (
        <div className="diff-line diff-add" data-testid="diff-add-line" key={`add-${i}`}>
          <span className="diff-sign" aria-hidden>
            +
          </span>
          {line}
        </div>
      ))}
    </pre>
  );
}

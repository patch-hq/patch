import type { JSX } from 'react';
import { errorCopy } from '@patch/wire';
import { useUiStore } from '../../../stores/uiStore.js';
import { openDiffForFile } from '../../../lib/openDiff.js';
import { ToolDisclosure } from '../../../components/ToolDisclosure.js';

// File-edit tool-call row: a click-to-open-editor summary plus a chevron
// that toggles the inline diff preview, collapsed by default like every
// other tool call (spec/14 ## Main chat panel: "Tool calls: collapsed by
// default with one-line summary; click to expand"). The chevron and the
// summary are separate click targets — expanding the preview must not also
// open the Monaco editor, and vice versa.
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
          <button
            type="button"
            className="tool-call-open-diff link-btn"
            data-testid="tool-call-open-diff"
            onClick={() => {
              void openDiffForFile(chatId, filePath).catch((err) => {
                useUiStore
                  .getState()
                  .pushError(errorCopy.title('editorFailed'), { detail: (err as Error).message });
              });
            }}
          >
            Open diff in editor
          </button>
          <InlineDiff filePath={filePath} oldStr={oldStr} newStr={newStr} />
        </>
      }
    />
  );
}

// Inline read-only unified diff for a file-edit tool, computed from the
// old/new strings carried in the stream's tool-call args (spec/14 ## Main chat
// panel — "inline unified diff view for file-edit tools (read-only preview
// from the stream)"). This is the lightweight in-stream preview; the docked
// Monaco diff editor (opened by clicking the summary) is the full surface.
// Removed lines are prefixed `−`, added lines `+`, colour-coded via the
// existing .diff-del / .diff-add styles.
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
      <div className="diff-path">{filePath}</div>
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

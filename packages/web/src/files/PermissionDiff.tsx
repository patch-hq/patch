import { fileKey, useChatStore, useFilesStore } from '@patch/client';
import { createEditor, type Editor } from '@patch/editor';
import { useEffect, useRef, type JSX } from 'react';
import { openChatFile } from './openFile.js';

interface Proposal {
  path: string;
  /** What the file would hold; null with `problem` when the request cannot apply. */
  proposed: string | null;
  problem?: string;
}

const text = (args: Record<string, unknown>, key: string): string =>
  typeof args[key] === 'string' ? args[key] : '';

/** The file an Edit or Write asks to change, and what it would hold afterwards. */
function propose(tool: string, args: Record<string, unknown>, current: string): Proposal | null {
  const path = text(args, 'file_path');
  if (path === '') return null;
  if (tool === 'Write') return { path, proposed: text(args, 'content') };
  if (tool !== 'Edit') return null;
  const [from, to] = [text(args, 'old_string'), text(args, 'new_string')];
  if (!current.includes(from)) {
    return { path, proposed: null, problem: 'The text to replace is not in the file.' };
  }
  const proposed =
    args['replace_all'] === true ? current.split(from).join(to) : current.replace(from, () => to);
  return { path, proposed };
}

/** An agent asking to Write or Edit shows the proposed change on the change view, read-only. */
export function PermissionDiff({
  chatId,
  tool,
  args,
}: {
  chatId: string;
  tool: string | undefined;
  args: unknown;
}): JSX.Element | null {
  const chat = useChatStore((s) => s.chats[chatId]);
  const a = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : null;
  const requested = a ? text(a, 'file_path') : '';
  const path = requested.startsWith('/') || !chat ? requested : `${chat.folder}/${requested}`;
  const hostId = chat?.hostId ?? '';
  const file = useFilesStore((s) => s.files[fileKey(hostId, path)]);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);

  useEffect(() => {
    if (path !== '' && hostId !== '') void useFilesStore.getState().open(hostId, path);
  }, [hostId, path]);

  const settled = file !== undefined && (file.content !== null || file.error !== null);
  const current = file?.content ?? '';
  const proposal = a && tool && settled ? propose(tool, a, current) : null;
  const proposed = proposal?.proposed ?? null;

  useEffect(() => {
    if (proposed === null || !host.current) return;
    if (editor.current) {
      editor.current.setDoc(proposed);
      editor.current.setBaseline(current);
      return;
    }
    editor.current = createEditor(host.current, {
      path,
      doc: proposed,
      baseline: current,
      readOnly: true,
    });
  }, [proposed, current, path]);
  useEffect(
    () => () => {
      editor.current?.destroy();
      editor.current = null;
    },
    [],
  );

  if (!proposal) return null;
  return (
    <div className="fx-diff" data-testid="permission-diff">
      <div className="fx-crumbs">
        <b>{path.slice(path.lastIndexOf('/') + 1)}</b>
        <span className="sp" />
        <button
          type="button"
          className="link-btn"
          data-testid="permission-diff-open"
          onClick={() => openChatFile(chatId, path)}
        >
          Open file
        </button>
      </div>
      {proposal.problem ? (
        <div className="fx-error" role="alert">
          {proposal.problem}
        </div>
      ) : (
        <div className="fx-cm" ref={host} />
      )}
    </div>
  );
}

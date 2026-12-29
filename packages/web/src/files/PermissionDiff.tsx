import { fileKey, useChatStore, useFilesStore, useHeldApproval } from '@patch/client';
import { markCode } from '@patch/wire';
import { createEditor, type Editor } from '@patch/editor';
import { useEffect, useRef, useState, type JSX } from 'react';
import { watchEndShown } from '../lib/endShown.js';
import { openChatFile } from './openFile.js';

export interface Proposal {
  path: string;
  /** What the file holds now. */
  current: string;
  /** What the file would hold; null with `problem` when the request cannot apply. */
  proposed: string | null;
  problem?: string;
}

const text = (args: Record<string, unknown>, key: string): string =>
  typeof args[key] === 'string' ? args[key] : '';

/** What the file would hold after an Edit or a Write. */
function propose(
  tool: string,
  args: Record<string, unknown>,
  current: string,
): Pick<Proposal, 'proposed' | 'problem'> {
  if (tool === 'Write') return { proposed: text(args, 'content') };
  const [from, to] = [text(args, 'old_string'), text(args, 'new_string')];
  if (!current.includes(from)) {
    return { proposed: null, problem: 'The text to replace is not in the file.' };
  }
  return {
    proposed:
      args['replace_all'] === true ? current.split(from).join(to) : current.replace(from, () => to),
  };
}

/** The change an Edit or Write asks to make to its file as it is now; null for any other request, and until the file is read. */
export function useProposal(
  chatId: string,
  tool: string | undefined,
  args: unknown,
): Proposal | null {
  const chat = useChatStore((s) => s.chats[chatId]);
  const edits = tool === 'Edit' || tool === 'Write';
  const a =
    edits && typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : null;
  const requested = a ? text(a, 'file_path') : '';
  const path = requested.startsWith('/') || !chat ? requested : `${chat.folder}/${requested}`;
  const hostId = chat?.hostId ?? '';
  const file = useFilesStore((s) => s.files[fileKey(hostId, path)]);

  useEffect(() => {
    if (requested !== '' && hostId !== '') void useFilesStore.getState().open(hostId, path);
  }, [hostId, path, requested]);

  if (!a || !tool || requested === '' || !file) return null;
  if (file.content === null && file.error === null) return null;
  const current = file.content ?? '';
  return { path, current, ...propose(tool, a, current) };
}

/** An agent asking to Write or Edit shows the proposed change on the change view, read-only. */
export function PermissionDiff({
  chatId,
  proposal: { path, current, proposed, problem },
}: {
  chatId: string;
  proposal: Proposal;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const [read, setRead] = useState<string | null>(null);
  useHeldApproval(proposed !== read);

  useEffect(() => {
    if (proposed === null || !host.current) return;
    const [doc, baseline] = [markCode(proposed), markCode(current)];
    if (editor.current) {
      editor.current.setDoc(doc);
      editor.current.setBaseline(baseline);
      return;
    }
    editor.current = createEditor(host.current, {
      path,
      doc,
      baseline,
      readOnly: true,
      onlyChanges: true,
    });
  }, [proposed, current, path]);
  useEffect(
    () => (proposed === null ? undefined : watchEndShown(host.current!, () => setRead(proposed))),
    [proposed],
  );
  useEffect(
    () => () => {
      editor.current?.destroy();
      editor.current = null;
    },
    [],
  );

  return (
    <div className="fx-diff" data-testid="permission-diff">
      <div className="fx-crumbs">
        <b>{markCode(path.slice(path.lastIndexOf('/') + 1))}</b>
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
      {problem ? (
        <div className="fx-error" role="alert">
          {problem}
        </div>
      ) : (
        <div className="fx-cm" ref={host} />
      )}
    </div>
  );
}

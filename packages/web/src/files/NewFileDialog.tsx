import { api, newFileErrorText } from '@patch/client';
import { useState, type FormEvent, type JSX } from 'react';
import { HostFolderPicker } from '../components/HostFolderPicker.js';
import { Modal } from '../components/Modal.js';
import { useFilesUiStore, type NewFileDraft } from './filesUiStore.js';
import { openFile } from './openFile.js';
import { useExplorerHost, useExplorerRoot } from './explorer/useExplorer.js';

const FORM = 'new-file-form';

/** A name and a folder, wherever New file was asked for; the file opens once made (spec/14 § New file). */
export function NewFileDialog(): JSX.Element | null {
  const draft = useFilesUiStore((s) => s.newFile);
  return draft ? <Card draft={draft} /> : null;
}

function Card({ draft }: { draft: NewFileDraft }): JSX.Element {
  const close = useFilesUiStore((s) => s.closeNewFile);
  const explorerHost = useExplorerHost();
  const explorerRoot = useExplorerRoot(explorerHost);
  const [picked, setPicked] = useState(draft.place);
  const { hostId, folder } = picked ?? { hostId: explorerHost ?? '', folder: explorerRoot ?? '' };
  const [typed, setTyped] = useState(draft.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const name = typed.trim();
  const ready = name !== '' && !name.includes('/') && folder !== '' && !creating;

  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ready) return;
    setCreating(true);
    try {
      const { path } = await api.hostFileCreate(hostId, `${folder === '/' ? '' : folder}/${name}`);
      close();
      openFile(hostId, path, draft.intent ? { intent: draft.intent } : {});
    } catch (err) {
      setError(newFileErrorText(err, name));
      setCreating(false);
    }
  };

  return (
    <Modal testId="new-file" label="New file" className="modal-card confirm-modal" onClose={close}>
      <h2 className="modal-title">New file</h2>
      {/* The folder picker holds a form of its own, so it sits outside this one. */}
      <form id={FORM} onSubmit={(e) => void create(e)}>
        <label className="fx-new-label">
          Name
          <input
            className="field"
            data-testid="new-file-name"
            autoFocus
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setError(null);
            }}
          />
        </label>
      </form>
      {error ? (
        <p className="fx-new-error" role="alert" data-testid="new-file-error">
          {error}
        </p>
      ) : null}
      <div className="fx-new-label">
        Folder
        <HostFolderPicker
          hostId={hostId}
          folder={folder}
          testid="new-file-folder"
          onChange={(nextHost, nextFolder) => {
            setPicked({ hostId: nextHost, folder: nextFolder });
            setError(null);
          }}
        />
      </div>
      <div className="modal-actions">
        <button type="button" className="btn btn-lg" onClick={close}>
          Cancel
        </button>
        <button
          type="submit"
          form={FORM}
          className="btn btn-lg btn-primary"
          data-testid="new-file-create"
          disabled={!ready}
        >
          Create
        </button>
      </div>
    </Modal>
  );
}

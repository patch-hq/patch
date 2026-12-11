import { useRef, type JSX, type KeyboardEvent, type RefObject } from 'react';
import { folderName } from '@patch/wire';
import { FolderPopup } from './FolderPopup.js';
import type { FolderChoice } from './useFolderChoice.js';

interface ProjectRowProps {
  choice: FolderChoice;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Wraps the pill and its pop-up, so a press on either is not a click-off. */
  anchorRef: RefObject<HTMLDivElement | null>;
  onChoose: (path: string) => void;
}

/** The Project row: chips for the head of the picker's list, then the pill that opens the rest. */
export function ProjectRow({
  choice,
  open,
  setOpen,
  anchorRef,
  onChoose,
}: ProjectRowProps): JSX.Element {
  const { folder, quickFolders } = choice;
  const folderIsQuick = folder !== '' && quickFolders.includes(folder);
  const projectRowEmpty = quickFolders.length === 0 && folder.trim() === '';
  // Left/Right walk the chips like a segmented control, only while one of them has
  // focus, so the composer's text cursor keeps its arrows.
  const quickFolderRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  function handleQuickFolderKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (quickFolders.length === 0) return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const currentIndex = quickFolders.indexOf(folder);
    const nextIndex =
      currentIndex === -1
        ? e.key === 'ArrowRight'
          ? 0
          : quickFolders.length - 1
        : (currentIndex + delta + quickFolders.length) % quickFolders.length;
    const next = quickFolders[nextIndex];
    if (next === undefined) return;
    choice.adoptFolder(next, choice.pickerHostId);
    quickFolderRefs.current.get(next)?.focus();
  }
  return (
    <>
      {projectRowEmpty ? null : <span className="new-chat-setup-label top">Project</span>}
      <div className={`new-chat-project-cell${projectRowEmpty ? ' is-empty' : ''}`} ref={anchorRef}>
        <div className="new-chat-setup-row">
          <div
            className="new-chat-quick"
            data-testid="new-chat-quick"
            onKeyDown={handleQuickFolderKeyDown}
          >
            {choice.quickFolders.map((f) => (
              <button
                key={f}
                ref={(el) => {
                  if (el) quickFolderRefs.current.set(f, el);
                  else quickFolderRefs.current.delete(f);
                }}
                type="button"
                className={`chip folder-quick ${f === choice.folder ? 'selected' : ''}`}
                data-testid={`folder-quick-${f}`}
                aria-pressed={f === choice.folder}
                onClick={() => onChoose(f)}
              >
                {choice.folderOptionLabels[choice.folderOptions.indexOf(f)]}
              </button>
            ))}
          </div>
          {/* Folder picker pop-up (spec/14 § Sidebar §8): the pill opens the
              full list, the browse tree and the ad-hoc path field. It reads
              the chosen folder only when no chip does. */}
          <div className="folder-picker">
            {choice.folder.trim() === '' ? null : (
              <button
                type="button"
                className={`chip folder-pill ${choice.folder !== '' && !folderIsQuick ? 'selected' : ''}`}
                data-testid="new-chat-folder-pill"
                title={choice.folder || undefined}
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {/* The folder's BASENAME when no chip shows the choice (an ad-hoc or
                browsed path, or one past the chips); otherwise the pill is the
                way to the rest of the list and says so. The full path is the tooltip. */}
                <span className="folder-pill-label">
                  {folderIsQuick ? 'Other…' : folderName(choice.folder)}
                </span>
                <span className="folder-pill-caret" aria-hidden>
                  ▾
                </span>
              </button>
            )}
            {open ? (
              <FolderPopup
                key={choice.pickerHostId}
                choice={choice}
                onChoose={onChoose}
                onClose={() => setOpen(false)}
              />
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

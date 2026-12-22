import { useRef, type JSX, type KeyboardEvent, type RefObject } from 'react';
import { Search } from 'lucide-react';
import { folderName } from '@patch/wire';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { FolderPicker } from '../../components/FolderPicker.js';
import type { FolderChoice } from './useFolderChoice.js';

interface ProjectRowProps {
  choice: FolderChoice;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Wraps the pill and its pop-up, so a press on either is not a click-off. */
  anchorRef: RefObject<HTMLDivElement | null>;
  onChoose: (path: string) => void;
  /** What the pop-up's search box opens holding. */
  seed: string;
}

/** The Project row: chips for the head of the picker's list, then the pill that opens the rest. */
export function ProjectRow({
  choice,
  open,
  setOpen,
  anchorRef,
  onChoose,
  seed,
}: ProjectRowProps): JSX.Element {
  const { folder, quickFolders } = choice;
  // The folder sheet is fixed to the window but lives inside the cell, so a press in it is a press in the cell.
  useDismissOnClickOff(open, [anchorRef], () => setOpen(false));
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
            {folderIsQuick || choice.folder.trim() === '' ? null : (
              <button
                type="button"
                className="chip folder-quick selected"
                data-testid="new-chat-folder-chosen"
                aria-pressed
                onClick={() => onChoose(choice.folder)}
              >
                {folderName(choice.folder)}
              </button>
            )}
          </div>
          {/* The way to everything else (spec/14 § New-chat setup row): the
              projects past the chips, a typed path, or the host's folders. It
              always reads More, whatever is chosen. */}
          <div className="folder-picker">
            {projectRowEmpty ? null : (
              <button
                type="button"
                className="chip folder-pill"
                data-testid="new-chat-folder-pill"
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Search size={14} aria-hidden />
                <span className="folder-pill-label">More</span>
              </button>
            )}
            {open ? (
              <FolderPicker
                key={`${choice.pickerHostId}:${seed}`}
                hostId={choice.pickerHostId}
                projects={choice.folderOptions}
                selected={choice.folder}
                initialQuery={seed}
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

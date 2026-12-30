import {
  activeFileToken,
  type ChipToken,
  type FileChoice,
  type FileChoices,
  fileToken,
  markedParts,
  spliceCompletion,
  useFileChoices,
} from '@patch/client';
import { FileText, Folder } from 'lucide-react';
import type { JSX, RefObject } from 'react';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { type MenuKeys, useMenuState } from './useMenuState.js';

export interface FileMenuState extends MenuKeys, FileChoices {
  query: string;
  complete(file: FileChoice): void;
}

interface Options {
  body: string;
  cursorPos: number;
  chips: readonly ChipToken[];
  hostId: string | null;
  folder: string;
  formRef: RefObject<HTMLElement | null>;
  /** Writes the text with the file's token in it back into the draft and parks the caret. */
  applyBody(text: string, cursor: number): void;
}

/** The `@` menu: picking a file or folder names it in the message (spec/14 § Composer — File references). */
export function useFileMenu({
  body,
  cursorPos,
  chips,
  hostId,
  folder,
  formRef,
  applyBody,
}: Options) {
  const token = activeFileToken(body, cursorPos, chips);
  const { open, keys, dismiss, reopen } = useMenuState(token?.query ?? null);
  const choices = useFileChoices(hostId, folder.trim(), open ? token!.query : null);

  let menu: FileMenuState | null = null;
  if (token !== null && choices !== null) {
    const complete = (file: FileChoice): void => {
      const { text, cursor } = spliceCompletion(body, token.start, cursorPos, fileToken(file.path));
      applyBody(text, cursor);
      dismiss();
    };
    menu = { ...choices, ...keys(choices.items, complete), query: token.query, complete };
  }
  useDismissOnClickOff(menu !== null, [formRef], dismiss);
  return { menu, reopen };
}

export function FileMenu({ menu }: { menu: FileMenuState }): JSX.Element {
  return (
    <div className="composer-skill-popover">
      <div className="composer-skill-menu" data-testid="composer-file-menu" role="listbox">
        {menu.error !== null ? (
          <p className="composer-skill-error" data-testid="composer-file-error">
            {menu.error}
          </p>
        ) : menu.items.length === 0 ? (
          <p className="composer-skill-empty" data-testid="composer-file-empty">
            No matching file
          </p>
        ) : (
          menu.items.map((file, i) => {
            const Icon = file.kind === 'dir' ? Folder : FileText;
            const { before, match, after } = markedParts(file.name, menu.query);
            return (
              <button
                key={file.path}
                type="button"
                role="option"
                aria-selected={i === menu.activeIndex}
                ref={
                  i === menu.activeIndex
                    ? (el) => el?.scrollIntoView({ block: 'nearest' })
                    : undefined
                }
                className={`composer-file-option${i === menu.activeIndex ? ' active' : ''}`}
                data-testid="composer-file-option"
                data-path={file.path}
                onMouseMove={() => menu.setIndex(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  menu.complete(file);
                }}
              >
                <Icon size={16} aria-hidden />
                <span className="composer-file-name">
                  {before}
                  <mark>{match}</mark>
                  {after}
                </span>
                <span className="composer-file-folder">{file.folder}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

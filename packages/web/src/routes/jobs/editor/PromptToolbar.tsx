import type { JSX } from 'react';
import { Bold, Heading, Italic, List, ListOrdered, type LucideIcon } from 'lucide-react';
import {
  bold,
  bullets,
  heading,
  italic,
  numbered,
  type MarkdownEdit,
} from '../../../components/markdownToolbar.js';

const TOOLS: ReadonlyArray<readonly [string, LucideIcon, MarkdownEdit]> = [
  ['Bold', Bold, bold],
  ['Italic', Italic, italic],
  ['Heading', Heading, heading],
  ['Bulleted list', List, bullets],
  ['Numbered list', ListOrdered, numbered],
];

/** Markdown buttons for a PromptEditor's toolbar slot; `children` go at the far end. */
export function PromptToolbar({
  run,
  children,
}: {
  run: (edit: MarkdownEdit) => void;
  children?: JSX.Element | null;
}): JSX.Element {
  return (
    <>
      {TOOLS.map(([label, Icon, edit]) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={label}
          // Keep the textarea's selection: a button takes focus on mousedown.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => run(edit)}
        >
          <Icon size={15} aria-hidden />
        </button>
      ))}
      <span className="prompt-editor-tools-end">{children}</span>
    </>
  );
}

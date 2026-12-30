import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { type ChipToken, resolveSkillEditTarget, type SkillEditTarget } from '@patch/client';
import { openFile, openFileReference } from '../../files/openFile.js';
import { computeTooltipPosition, type TooltipPosition } from '../../lib/tooltipPosition.js';
import { SkillPreviewPanel } from '../SkillPreviewPanel.js';
import { BUILTIN_COMMANDS, type useSkillMenu } from './useSkillMenu.js';

interface PreviewState {
  name: string;
  isBuiltin: boolean;
  target: SkillEditTarget;
  rect: DOMRect;
}

interface Props {
  body: string;
  chips: readonly ChipToken[];
  providerCommands: ReadonlySet<string>;
  skillData: ReturnType<typeof useSkillMenu>['skillData'];
  hostId: string;
  /** What a file chip's path is relative to. */
  folder: string;
}

/** Draws the draft's text back over the transparent textarea with each completed `/<skill>` and `@"<path>"` boxed and tappable. */
export function ChipMirror({
  body,
  chips,
  providerCommands,
  skillData,
  hostId,
  folder,
}: Props): JSX.Element {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<TooltipPosition | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useDismissOnClickOff(preview !== null, [popoverRef], () => setPreview(null));

  // Paint invisibly first so the popover can be measured, then place it.
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!preview || !el) {
      setPos(null);
      return;
    }
    setPos(
      computeTooltipPosition(preview.rect, el.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  }, [preview]);

  // The close is delayed so the pointer can cross the gap to the popover's Edit link.
  function cancelClose(): void {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }
  function scheduleClose(name?: string): void {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setPreview((cur) => (name === undefined || cur?.name === name ? null : cur));
    }, 250);
  }
  useEffect(() => cancelClose, []);

  const stateFor = (name: string, chip: HTMLElement): PreviewState => {
    const isBuiltin = BUILTIN_COMMANDS.some((c) => c.name === name);
    return {
      name,
      isBuiltin,
      target: isBuiltin
        ? null
        : resolveSkillEditTarget({ skill: name, paths: skillData.paths, hostId }),
      rect: chip.getBoundingClientRect(),
    };
  };

  const nodes: JSX.Element[] = [];
  let cursor = 0;
  chips.forEach((chip, i) => {
    if (chip.start > cursor)
      nodes.push(<span key={`text-${i}`}>{body.slice(cursor, chip.start)}</span>);
    cursor = chip.end;
    if (chip.kind === 'file') {
      // The quotes keep their width, so the drawn text stays over the textarea's own.
      const [sigil, path] = [
        body.slice(chip.start, chip.start + 1),
        body.slice(chip.start + 2, chip.end - 1),
      ];
      nodes.push(
        <span
          key={`chip-${i}`}
          className="composer-chip"
          data-testid="composer-file-chip"
          data-path={chip.path}
          onClick={(e) => {
            e.preventDefault();
            openFileReference(hostId, folder, chip.path);
          }}
        >
          {sigil}
          <span className="composer-chip-quote">&quot;</span>
          {path}
          <span className="composer-chip-quote">&quot;</span>
        </span>,
      );
      return;
    }
    const isBuiltin = BUILTIN_COMMANDS.some((c) => c.name === chip.name);
    nodes.push(
      <span
        key={`chip-${i}`}
        className={`composer-chip${providerCommands.has(chip.name) && !isBuiltin ? ' command' : ''}`}
        data-testid="composer-chip"
        data-skill={chip.name}
        onMouseEnter={(e) => {
          cancelClose();
          setPreview(stateFor(chip.name, e.currentTarget));
        }}
        onMouseLeave={() => scheduleClose(chip.name)}
        onClick={(e) => {
          e.preventDefault();
          const next = stateFor(chip.name, e.currentTarget);
          if (next.target && 'path' in next.target) {
            setPreview(null);
            openFile(next.target.hostId, next.target.path, { intent: 'add' });
          } else setPreview(next);
        }}
      >
        /{chip.name}
      </span>,
    );
  });
  if (cursor < body.length) nodes.push(<span key="text-tail">{body.slice(cursor)}</span>);
  // A textarea gives a trailing newline its own last line; pre-wrap text does not, so the mirror needs a zero-width space there.
  if (body.endsWith('\n')) nodes.push(<span key="text-nl">{'​'}</span>);

  return (
    <>
      <div className="composer-chip-mirror" data-testid="composer-chip-mirror" aria-hidden>
        {nodes}
      </div>
      {preview
        ? createPortal(
            <div
              ref={popoverRef}
              className="composer-chip-preview-popover"
              data-testid="composer-chip-preview-popover"
              onMouseEnter={cancelClose}
              onMouseLeave={() => scheduleClose()}
              style={{
                position: 'fixed',
                top: pos?.top ?? 0,
                left: pos?.left ?? 0,
                visibility: pos ? 'visible' : 'hidden',
              }}
            >
              <SkillPreviewPanel
                item={{
                  name: preview.name,
                  isBuiltin: preview.isBuiltin,
                  description: preview.isBuiltin
                    ? BUILTIN_COMMANDS.find((c) => c.name === preview.name)?.description
                    : skillData.descriptions[preview.name],
                }}
                target={preview.target}
                frontmatter={skillData.frontmatter}
              />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

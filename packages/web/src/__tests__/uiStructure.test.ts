// Dialogs and pop-ups are built once (components/Modal.tsx, lib/dismissOnClickOff.ts).
// These rules stop a second copy of either growing back.
//
// Source-scanned, like stylesStructure.test.ts.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SRC = resolve(process.cwd(), 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [relative(SRC, path)] : [];
  });
}

const files = sources(SRC);
const text = (file: string): string => readFileSync(join(SRC, file), 'utf8');

function using(pattern: RegExp, except: string[]): string[] {
  return files.filter((f) => !except.includes(f) && pattern.test(text(f)));
}

describe('ui structure', () => {
  it('only Modal draws the scrim and overlay of a dialog', () => {
    expect(using(/modal-backdrop|modal-overlay|ModalOverlay/, ['components/Modal.tsx'])).toEqual(
      [],
    );
  });

  it('only the click-off hook listens for a press outside a pop-up', () => {
    expect(
      using(/addEventListener\(\s*'(?:mousedown|pointerdown)'/, [
        'lib/dismissOnClickOff.ts',
        'components/TooltipHost.tsx',
        'components/GroupView.tsx',
        'screen/main.ts',
        // A swipe on the message itself, not a press outside it.
        'screen/swipeAway.ts',
      ]),
    ).toEqual([]);
  });

  it('strips are drawn by Banner, not by a class of their own', () => {
    expect(
      using(/className=["'][^"']*\b[a-z-]+-banner\b/, [
        'components/Banner.tsx',
        'components/Composer.tsx',
      ]),
    ).toEqual([]);
  });

  it('card buttons are btn, not a button style of the card', () => {
    expect(
      using(/className=["'][^"']*\b(?:limit-btn|si-btn|ask-human-done|vp-approve|vp-deny)\b/, []),
    ).toEqual([]);
  });

  it('only Popover places a pop-up against its anchor', () => {
    expect(using(/usePopupPlacement/, ['components/Popover.tsx', 'lib/popupPlacement.ts'])).toEqual(
      [],
    );
  });

  it('a button that opens a panel is a MenuButton, not a hand-rolled Popover', () => {
    expect(
      using(/<Popover\b/, [
        'components/MenuButton.tsx',
        'components/ModelPicker.tsx',
        'components/UsagePopover.tsx',
        'components/chips/ChipPopover.tsx',
        'routes/webhooks/GroupsMenu.tsx',
      ]),
    ).toEqual([]);
  });
});

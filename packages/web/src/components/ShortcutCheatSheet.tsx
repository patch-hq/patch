// ShortcutCheatSheet — modal opened by ⌘?. Renders SHORTCUT_TABLE per
// spec/14 § Discoverability ("⌘? opens a modal cheat-sheet").

import { usePreference } from '@patch/client';
import type { JSX } from 'react';
import { visibleShortcuts, shortcutLabel, shortcutScopeLabel } from '../lib/shortcuts.js';
import { chordGlyphs } from '../lib/dictateChord.js';
import { actionGlyphs } from '../lib/keymap.js';
import { useUiStore } from '../stores/uiStore.js';
import { CloseIcon } from './icons.js';
import { Modal } from './Modal.js';

export function ShortcutCheatSheet(): JSX.Element | null {
  const open = useUiStore((s) => s.cheatSheetOpen);
  const setOpen = useUiStore((s) => s.setCheatSheetOpen);
  const dictateChord = useUiStore((s) => s.dictateChord);
  const overrides = useUiStore((s) => s.shortcutOverrides);
  const prefs = usePreference((p) => p);

  if (!open) return null;
  return (
    <Modal
      testId="cheat-sheet"
      label="Keyboard shortcuts"
      className="modal-card cheat-sheet-card"
      onClose={() => setOpen(false)}
    >
      <header className="cheat-sheet-head">
        <h2>Keyboard shortcuts</h2>
        <button
          type="button"
          className="icon-btn cheat-sheet-close"
          aria-label="close"
          onClick={() => setOpen(false)}
        >
          <CloseIcon />
        </button>
      </header>
      <table className="cheat-sheet-table">
        <thead>
          <tr>
            <th>Keys</th>
            <th>Action</th>
            <th>Scope</th>
          </tr>
        </thead>
        <tbody>
          {visibleShortcuts(prefs).map((row) => (
            <tr key={`${row.keys}-${row.action}`}>
              {/* The table is written in macOS glyphs; the sheet draws it for
                    the keyboard reading it (spec/14 § Discoverability). */}
              <td className="kbd">
                {row.ids
                  ? row.ids.map((id) => shortcutLabel(actionGlyphs(id, overrides))).join(' / ')
                  : shortcutLabel(row.dictate ? chordGlyphs(dictateChord) : row.keys)}
              </td>
              <td>{row.action}</td>
              <td className="scope">{shortcutScopeLabel(row.scope)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="cheat-sheet-trouble" data-testid="cheat-sheet-troubleshooting">
        <h3>Troubleshooting</h3>
        <h4>Claude Code won't install</h4>
        <ul>
          <li>Use Retry install on the provider card, or restart Patch to try again.</li>
          <li>The installer needs a network connection that can reach downloads.claude.ai.</li>
          <li>
            To install by hand, run <code>curl -fsSL https://claude.ai/install.sh | bash</code> in a
            terminal, then restart Patch.
          </li>
          <li>
            The installer's own error is shown on the card; Patch's update log is at{' '}
            <code>~/.patch/logs/self-update.log</code>.
          </li>
        </ul>
      </section>
    </Modal>
  );
}

import { X } from 'lucide-react';
import type { JSX } from 'react';
import { deleteBinPaths } from './iconPaths.generated';

/**
 * Shared delete / close glyphs — the single source of truth for the app's
 * destructive-action and dismiss icons (spec/14-design-web.md § Icons).
 *
 * These controls used to render at a jumble of sizes (12, 13, 14, 16, 18, 20
 * and even a bare "×" text node), so a bin here and an × there never read the
 * same. They now share ONE generous size and come from this module, so every
 * delete/close control is consistent, comfortably large, and easy to hit.
 */
export const CLOSE_ICON_SIZE = 18;
export const DELETE_ICON_SIZE = 18;

/**
 * Dismiss / close glyph — banners, dialogs, chips, the file-editor toolbar.
 * A consistent, slightly heavier lucide × so it reads clearly at any size.
 * Decorative: the accessible name lives on the wrapping button.
 */
export function CloseIcon({
  size = CLOSE_ICON_SIZE,
  className,
}: {
  size?: number;
  className?: string;
}): JSX.Element {
  return <X size={size} strokeWidth={2.5} aria-hidden className={className} />;
}

/** A group and a plus: give this a group of its own. Drawn here because lucide has no such glyph. */
export function NewGroupIcon({ size }: { size: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect width="8" height="18" x="3" y="3" rx="1" />
      <path d="M17 9v6M14 12h6" />
    </svg>
  );
}

/**
 * Destructive-delete glyph — a friendlier "bin" than the flat lucide Trash2:
 * a lidded can with a jaunty raised lid, a little handle, and two ribs. The
 * shape is shared with the phone (tokens.json `icons`). A more
 * fun, more legible mark for a delete action. Bespoke SVG on purpose (not
 * lucide) — the `data-icon` marker makes that explicit.
 */
export function DeleteIcon({
  size = DELETE_ICON_SIZE,
  className,
}: {
  size?: number;
  className?: string;
}): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-icon="delete-bin"
      className={className}
    >
      {deleteBinPaths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/**
 * Zen-mode glyph — a yin-yang: outline circle, an S-curve splitting it, and a
 * dot in each half. Bespoke SVG (not lucide) in the same stroke style as the
 * other toolbar icons, so it takes the button's colour via currentColor.
 */
export function YinYangIcon({
  size = 16,
  className,
}: {
  size?: number;
  className?: string;
}): JSX.Element {
  return (
    <svg
      data-icon="yin-yang"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a5 5 0 0 1 0 10a5 5 0 0 0 0 10" />
      <circle cx="12" cy="7" r="1" fill="currentColor" />
      <circle cx="12" cy="17" r="1" fill="currentColor" />
    </svg>
  );
}

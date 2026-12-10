/** Absolute paths are cut earlier: only their tail identifies the project. */
const PATH_MAX_CHARS = 24;
/** Longest tooltip we draw; anything longer is cut so it always fits its box. */
export const TOOLTIP_MAX_CHARS = 60;

/**
 * Fit tooltip copy into the bubble. A long absolute path keeps its last two
 * segments (the part that identifies the project); any other long text is cut
 * with an ellipsis.
 */
export function fitTooltipText(text: string): string {
  const isPath = text.startsWith('/') && !/\s/.test(text);
  if (text.length <= (isPath ? PATH_MAX_CHARS : TOOLTIP_MAX_CHARS)) return text;
  if (isPath) {
    const tail = text.split('/').filter(Boolean).slice(-2).join('/');
    const short = `…/${tail}`;
    return short.length <= TOOLTIP_MAX_CHARS ? short : `…${short.slice(-(TOOLTIP_MAX_CHARS - 1))}`;
  }
  return `${text.slice(0, TOOLTIP_MAX_CHARS - 1)}…`;
}

/**
 * Whether a tooltip would only repeat what the element already shows in full:
 * its visible text is the tooltip text and nothing is clipped. Truncated text
 * (ellipsis, line clamp) is the case a tooltip exists for, so it is not redundant.
 */
export function tooltipRepeatsVisibleText(el: HTMLElement, text: string): boolean {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();
  if (norm(el.textContent ?? '') !== norm(text)) return false;
  const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  return !clipped;
}

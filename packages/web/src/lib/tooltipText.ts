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

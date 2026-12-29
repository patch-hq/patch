/** Calls `reached` whenever the end of what `box` scrolls through is on screen, now or later. Returns how to stop. */
export function watchEndShown(box: HTMLElement, reached: () => void): () => void {
  const look = (): void => {
    if (box.checkVisibility?.() === false) return;
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) reached();
  };
  const resized = new ResizeObserver(look);
  resized.observe(box);
  box.addEventListener('scroll', look);
  look();
  return () => {
    resized.disconnect();
    box.removeEventListener('scroll', look);
  };
}

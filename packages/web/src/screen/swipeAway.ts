/** Lets `node` be swiped away to either side. A swipe is not also a tap on it. */
export function swipeAway(node: HTMLElement, away: () => void): void {
  let from: { x: number; id: number } | null = null;
  let dx = 0;
  const rest = (): void => {
    from = null;
    node.style.transform = '';
    node.style.opacity = '';
  };
  node.addEventListener('pointerdown', (e) => {
    from = { x: e.clientX, id: e.pointerId };
    dx = 0;
  });
  node.addEventListener('pointermove', (e) => {
    if (from?.id !== e.pointerId) return;
    dx = e.clientX - from.x;
    if (Math.abs(dx) < 10) return;
    node.setPointerCapture(e.pointerId);
    node.style.transform = `translateX(${dx}px)`;
    node.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / node.offsetWidth));
  });
  node.addEventListener('pointerup', () => {
    if (from === null) return;
    rest();
    if (Math.abs(dx) > Math.min(120, node.offsetWidth / 3)) away();
  });
  node.addEventListener('pointercancel', rest);
  node.addEventListener('click', (e) => Math.abs(dx) >= 10 && e.stopPropagation());
}

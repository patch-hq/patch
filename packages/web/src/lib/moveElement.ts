declare global {
  interface Element {
    /** Absent in Safari. */
    moveBefore?(node: Node, child: Node | null): void;
  }
}

/** Out of sight but in the document, which is what keeps a frame's page loaded. */
const parking = document.createElement('div');
parking.hidden = true;
parking.dataset['testid'] = 'parked-tabs';
document.body.append(parking);

/** Move `el` into `to`. A frame inside it keeps its page, except in Safari, where any move loads it again. */
export function moveInto(to: Element, el: Element): void {
  if (to.moveBefore && el.isConnected) to.moveBefore(el, null);
  else to.append(el);
}

export const park = (el: Element): void => moveInto(parking, el);

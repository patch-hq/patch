// Where a popover card sits: one rule for every menu and picker, so none runs off the screen.

import { describe, it, expect } from 'vitest';
import { placeAtEdge, placeBeside } from '../src/lib/popoverPlace';

const win = { width: 400, height: 800, top: 20, bottom: 20 };

describe('placeAtEdge', () => {
  it('drops from under the header, capped above the bottom inset', () => {
    const p = placeAtEdge(win, 'top', 'right');
    expect(p.top).toBe(20 + 52);
    expect(p.maxHeight).toBe(800 - 72 - 20 - 12);
  });

  it('rises over the composer, full width on request', () => {
    const p = placeAtEdge(win, 'bottom', 'full');
    expect(p.bottom).toBe(20 + 48 + 12);
    expect(p.left).toBe(12);
    expect(p.right).toBe(12);
  });
});

describe('placeBeside', () => {
  const a = { x: 300, y: 100, width: 40, height: 30 };

  it('auto aligns to the edge on the control’s side of the window, so the card grows inward', () => {
    expect(placeBeside(win, { ...a, x: 20 }, 'auto', Infinity).left).toBe(20);
    expect(placeBeside(win, a, 'auto', Infinity).right).toBe(400 - 340);
  });

  it('drops below the control, right-aligned with it', () => {
    const p = placeBeside(win, a, 'right', Infinity);
    expect(p.top).toBe(100 + 30 + 8);
    expect(p.right).toBe(400 - 340);
  });

  it('opens upward when there is more room above', () => {
    const low = { ...a, y: 700 };
    const p = placeBeside(win, low, 'left', 360);
    expect(p.top).toBeUndefined();
    expect(p.bottom).toBe(800 - 700 + 8);
    expect(p.maxHeight).toBe(360);
  });

  it('never gets narrower than its control', () => {
    expect(placeBeside(win, { ...a, width: 300 }, 'left', 360).minWidth).toBe(300);
  });
});

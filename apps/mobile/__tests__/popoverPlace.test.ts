// Where a popover sits: against its control, inside the area it may draw in, on every edge and size.

import { describe, it, expect } from 'vitest';
import { MARGIN, placeBeside, type Rect } from '../src/lib/popoverPlace';

const area = { x: 0, y: 20, width: 400, height: 760 };
const at = (x: number, y: number, width = 40, height = 40): Rect => ({ x, y, width, height });

describe('placeBeside', () => {
  it('opens under a control at the top, lined up with it', () => {
    expect(placeBeside(area, at(300, 60))).toEqual({
      vertical: { top: 60 - 20 + 40 + 8 },
      maxHeight: 760 - 88 - 12,
      side: 'right',
      indent: 400 - 340 - 12,
    });
  });

  it('opens over a control at the bottom, on the side the control is on', () => {
    const p = placeBeside(area, at(20, 700));
    expect(p.vertical).toEqual({ bottom: 780 - 700 + 8 });
    expect(p.side).toBe('left');
    expect(p.indent).toBe(8);
    expect(p.maxHeight).toBe(700 - 20 - 8 - 12);
  });

  // The attach menu left the top of the screen while the keyboard was up.
  it('stays just over a control the keyboard has lifted', () => {
    const lifted = { ...area, height: 440 };
    const p = placeBeside(lifted, at(20, 380));
    expect(p.vertical).toEqual({ bottom: 460 - 380 + 8 });
    expect(p.maxHeight).toBe(380 - 20 - 8 - 12);
  });

  it('opens downwards while there is a menu’s worth of room, even with more above', () => {
    expect(placeBeside(area, at(20, 400)).vertical).toHaveProperty('top');
    expect(placeBeside(area, at(20, 500)).vertical).toHaveProperty('bottom');
  });

  it('is inside the area for a control anywhere in it, at every keyboard height', () => {
    for (const height of [200, 440, 760])
      for (let x = 0; x <= 360; x += 20)
        for (let y = 20; y <= 20 + height - 40; y += 20) {
          const p = placeBeside({ ...area, height }, at(x, y));
          const offset = 'top' in p.vertical ? p.vertical.top : p.vertical.bottom;
          expect(offset).toBeGreaterThan(0);
          if (p.maxHeight > 0) expect(offset + p.maxHeight).toBeLessThanOrEqual(height - MARGIN);
          expect(p.indent).toBeGreaterThanOrEqual(0);
        }
  });
});

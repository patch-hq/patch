import { describe, expect, it } from 'vitest';
import { cardArrow, type CardQuote } from '../src/permissions/cardArrow.js';

const quote = (start: number, more = true): CardQuote => ({ start, end: start + 200, more });
const box = (top: number, more = true) => ({ top, height: 300, more });
/** The quotes at the card's even places. */
const quotes = (...q: CardQuote[]) => new Map(q.map((each, i) => [i * 2, each]));

describe('the arrow on a sensitive action’s card', () => {
  it('points down the first unread quote whose end is on screen', () => {
    expect(cardArrow(box(0), quotes(quote(40), quote(90)))).toEqual({ at: 'quote', index: 0 });
    expect(cardArrow(box(0), quotes(quote(40, false), quote(90)))).toEqual({
      at: 'quote',
      index: 2,
    });
  });

  it('points on down the card while no such quote is on screen', () => {
    expect(cardArrow(box(0), quotes(quote(150)))).toEqual({ at: 'down' });
    expect(cardArrow(box(220), quotes(quote(40)))).toEqual({ at: 'down' });
    expect(cardArrow(box(0), quotes(quote(40, false)))).toEqual({ at: 'down' });
  });

  it('points back up, at the end, to the nearest quote left unread', () => {
    const atEnd = (...q: CardQuote[]) => cardArrow(box(900, false), quotes(...q));
    expect(atEnd(quote(40), quote(400), quote(700, false))).toEqual({
      at: 'up',
      index: 2,
      to: 400,
    });
    expect(atEnd(quote(40), quote(400, false))).toEqual({ at: 'up', index: 0, to: 40 });
  });

  it('leads up to where the quote’s own arrow shows, even for a quote taller than the box', () => {
    const tall = new Map([[0, { start: 40, end: 640, more: true }]]);
    expect(cardArrow(box(900, false), tall)).toEqual({ at: 'up', index: 0, to: 340 });
    expect(cardArrow(box(340), tall)).toEqual({ at: 'quote', index: 0 });
  });

  it('is gone once all is read, and before anything is measured', () => {
    expect(cardArrow(box(900, false), quotes(quote(40, false)))).toBeNull();
    const unmeasured = new Map([[0, { start: 0, end: 0, more: true }]]);
    expect(cardArrow({ top: 0, height: 0, more: false }, unmeasured)).toBeNull();
  });
});

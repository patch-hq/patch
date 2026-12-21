import { describe, it, expect } from 'vitest';
import { answerRevealDelta } from '../src/lib/answerReveal';

const list = { y: 100, height: 400 };

describe('answerRevealDelta', () => {
  it('is 0 when the box is inside the viewport', () => {
    expect(answerRevealDelta(list, { y: 200, height: 60 })).toBe(0);
  });

  it('moves older content down by how far the box sits above the top edge', () => {
    expect(answerRevealDelta(list, { y: 40, height: 60 })).toBe(60);
  });

  it('moves it up by how far the box sits below the bottom edge', () => {
    expect(answerRevealDelta(list, { y: 480, height: 60 })).toBe(-40);
  });

  it('shows the bottom of a box taller than the viewport', () => {
    expect(answerRevealDelta(list, { y: 50, height: 600 })).toBe(-150);
  });
});

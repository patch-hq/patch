import { describe, expect, it } from 'vitest';
import { planChips, type FitGroup } from '../lib/chipFit.js';

const agents = (n: number, w = 100): FitGroup => ({
  kind: 'agent',
  items: Array.from({ length: n }, () => w),
  count: 70,
});
const watches = (n: number, w = 100): FitGroup => ({
  kind: 'watch',
  items: Array.from({ length: n }, () => w),
  count: 70,
});
const plan = (available: number, groups: FitGroup[], fixed: number[] = []) =>
  planChips(available, 0, fixed, groups, 30);
const asPlan = (collapsed: string[], shown: number) => ({ collapsed: new Set(collapsed), shown });

describe('planChips', () => {
  it('draws every item when everything fits', () => {
    expect(plan(500, [agents(3), watches(2)])).toEqual(asPlan([], 2));
  });

  it('collapses the kind with the most items first', () => {
    expect(plan(450, [agents(3), watches(2)])).toEqual(asPlan(['agent'], 2));
  });

  it('collapses one kind at a time, only as many as it takes', () => {
    expect(plan(200, [agents(3), watches(2)])).toEqual(asPlan(['agent', 'watch'], 2));
  });

  it('collapses the larger kind first whatever the kind order', () => {
    expect(plan(450, [watches(2), agents(3)])).toEqual(asPlan(['agent'], 2));
  });

  it('counts the chips that are always there', () => {
    expect(plan(500, [agents(3), watches(2)], [100])).toEqual(asPlan(['agent'], 2));
  });

  it('counts the gaps between chips', () => {
    expect(planChips(102, 2, [], [agents(2, 50)], 30)).toEqual(asPlan([], 1));
    expect(planChips(101, 2, [], [agents(2, 50)], 30)).toEqual(asPlan(['agent'], 1));
  });

  it('folds trailing counts into "+N" when even counts do not fit', () => {
    expect(plan(120, [agents(3), watches(2)])).toEqual(asPlan(['agent', 'watch'], 1));
  });

  it('keeps only "+N" when not even one count fits', () => {
    expect(plan(40, [agents(3), watches(2)])).toEqual(asPlan(['agent', 'watch'], 0));
  });

  it('shows a lone item as a count only when its chip does not fit', () => {
    expect(plan(100, [agents(1)])).toEqual(asPlan([], 1));
    expect(plan(80, [agents(1, 200)])).toEqual(asPlan(['agent'], 1));
  });

  it('draws nothing for nothing', () => {
    expect(plan(0, [])).toEqual(asPlan([], 0));
  });
});

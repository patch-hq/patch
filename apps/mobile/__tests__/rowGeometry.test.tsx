// The list's idea of where each row sits (components/chat/rowGeometry): a row's position depends only on the
// rows before it, so laying one out never moves what the reader has in front of them.

import React from 'react';
import { describe, expect, it } from 'vitest';
import { actSync, findHost, renderRN } from './testUtils/render';
import { LIST_PADDING, createRowGeometry } from '../src/components/chat/rowGeometry';
import type { TimelineRow } from '../src/lib/transcriptRows';

const rows = (n: number): TimelineRow[] =>
  Array.from({ length: n }, (_, i) => ({ key: `r${i}` }) as TimelineRow);

function layOut(geometry: ReturnType<typeof createRowGeometry>, row: TimelineRow, height: number) {
  const cell = renderRN(
    React.createElement(geometry.Cell, { item: row, style: {}, children: null } as never),
  );
  actSync(() =>
    findHost(cell.root, (i) => i.type === 'View').props.onLayout({
      nativeEvent: { layout: { height } },
    }),
  );
}

describe('row geometry', () => {
  it('puts every row nobody has laid out at the same guessed height, after the list padding', () => {
    const g = createRowGeometry();
    const data = rows(4);
    const first = g.getItemLayout(data, 0);
    const third = g.getItemLayout(data, 2);
    expect(first.offset).toBe(LIST_PADDING);
    expect(third.offset - first.offset).toBe(2 * first.length);
    expect(g.getItemLayout(data, 3).length).toBe(first.length);
  });

  it('does not let one row being laid out move the rows before it, or the guess for the rest', () => {
    const g = createRowGeometry();
    const data = rows(6);
    const before = data.map((_, i) => g.getItemLayout(data, i));
    layOut(g, data[3]!, 900);
    const after = data.map((_, i) => g.getItemLayout(data, i));
    for (const i of [0, 1, 2, 3]) expect(after[i]!.offset).toBe(before[i]!.offset);
    expect(after[3]!.length).toBe(900);
    expect(after[4]!.offset).toBe(before[4]!.offset + 900 - before[3]!.length);
    expect(after[5]!.length).toBe(before[5]!.length);
  });

  it('remembers a row at its laid-out height when the data is a new array', () => {
    const g = createRowGeometry();
    const data = rows(3);
    layOut(g, data[1]!, 500);
    expect(g.getItemLayout([...data], 1).length).toBe(500);
    expect(g.hasSeen('r1')).toBe(true);
    expect(g.hasSeen('r2')).toBe(false);
  });

  it('forgets every height on reset', () => {
    const g = createRowGeometry();
    const data = rows(3);
    layOut(g, data[1]!, 500);
    g.reset();
    expect(g.hasSeen('r1')).toBe(false);
    expect(g.getItemLayout(data, 1).length).toBe(g.getItemLayout(data, 2).length);
  });

  it('tells its owner when a row is laid out at a height it was not known by', () => {
    const g = createRowGeometry();
    const told: string[] = [];
    g.onSeen = (key) => told.push(key);
    const data = rows(2);
    layOut(g, data[0]!, 100);
    layOut(g, data[0]!, 100);
    layOut(g, data[0]!, 120);
    expect(told).toEqual(['r0', 'r0']);
  });
});

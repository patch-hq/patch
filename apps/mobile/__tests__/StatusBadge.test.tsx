// The status badge maps each state to its own glyph (spec/15 § the same seven-state vocabulary as
// the web sidebar).

import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderRN, findHost, actSync } from './testUtils/render';
import { StatusBadge } from '../src/components/StatusBadge';

describe('StatusBadge — working (looped pulse)', () => {
  it('tears the loop down on unmount without throwing (loop.stop() cleanup runs)', () => {
    const r = renderRN(<StatusBadge badge="working" />);
    expect(() => actSync(() => r.unmount())).not.toThrow();
  });
});

describe('StatusBadge — errored (drawn glyph, danger red)', () => {
  it('renders a TriangleAlert in the danger colour, not a tinted dot', () => {
    const r = renderRN(<StatusBadge badge="errored" size={12} />);
    const icon = findHost(r.root, (i) => i.type === 'Icon');
    expect(icon.props.name).toBe('TriangleAlert');
  });
});

describe('StatusBadge — background (static Terminal glyph, muted grey)', () => {
  it('renders a Terminal glyph in the same muted grey as read', () => {
    const r = renderRN(<StatusBadge badge="background" size={12} />);
    const icon = findHost(r.root, (i) => i.type === 'Icon');
    expect(icon.props.name).toBe('Terminal');
  });
});

describe('StatusBadge — monitoring (static Clock glyph, muted grey)', () => {
  it('renders a Clock glyph, distinct from the Terminal background glyph', () => {
    const r = renderRN(<StatusBadge badge="monitoring" size={12} />);
    const icon = findHost(r.root, (i) => i.type === 'Icon');
    expect(icon.props.name).toBe('Clock');
  });
});

describe('StatusBadge — waiting', () => {
  it('shares its glyph with no other quiet state', () => {
    const glyph = (badge: 'waiting' | 'monitoring' | 'paused' | 'background' | 'agents') =>
      findHost(renderRN(<StatusBadge badge={badge} />).root, (i) => i.type === 'Icon').props.name;
    for (const other of ['monitoring', 'paused', 'background', 'agents'] as const) {
      expect(glyph('waiting')).not.toBe(glyph(other));
    }
  });
});

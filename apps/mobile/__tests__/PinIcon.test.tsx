// A pinned chat's pin is filled leaf-green; an unpinned one is an outline in the ordinary icon ink.
import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderRN, findHost } from './testUtils/render';
import { PinIcon } from '../src/components/PinIcon';
import { lightColors } from '../src/lib/theme';

describe('PinIcon', () => {
  it('fills the pin in the accent when pinned', () => {
    const r = renderRN(<PinIcon pinned size={20} />);
    const props = findHost(r.root, (i) => i.type === 'Icon' && i.props.name === 'Pin').props;
    expect(JSON.stringify(props)).toContain(lightColors.leaf);
    expect(JSON.stringify(props)).not.toContain(lightColors.ink2);
  });

  it('draws an unfilled outline when not pinned', () => {
    const r = renderRN(<PinIcon pinned={false} size={20} />);
    const json = JSON.stringify(
      findHost(r.root, (i) => i.type === 'Icon' && i.props.name === 'Pin').props,
    );
    expect(json).toContain(lightColors.ink2);
    expect(json).not.toContain(lightColors.leaf);
  });
});

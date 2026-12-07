// The picker's list opens under its own pill (spec/15 § Settings tab), not at a
// fixed place on the screen.

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { __setWindowDimensions } from 'react-native';
import { OptionPicker } from '../src/components/OptionPicker';
import { renderRN, findHost, byTestId, actAsync } from './testUtils/render';

afterEach(() => __setWindowDimensions({ height: 800 }));

describe('OptionPicker placement', () => {
  it('opens the list directly below the pill it belongs to', async () => {
    const r = renderRN(
      <OptionPicker
        testID="p"
        selectedId="a"
        selectedLabel="A"
        options={[{ id: 'a', label: 'A' }]}
        onSelect={() => {}}
        emptyText="none"
      />,
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('p')).props.onPress();
    });
    let list = findHost(r.root, byTestId('p-option-a')).parent!;
    while (list.props.style?.position !== 'absolute') list = list.parent!;
    const style = list.props.style;
    // The stub pill sits at x 16, y 300, 200 x 40.
    expect(style.top).toBe(300 + 40 + 4);
    expect(style.left).toBe(16);
    expect(style.width).toBeGreaterThanOrEqual(200);
  });

  it('opens upward, ending just above the pill, when there is no room below', async () => {
    __setWindowDimensions({ height: 420 });
    const r = renderRN(
      <OptionPicker
        testID="p"
        selectedId="a"
        selectedLabel="A"
        options={[{ id: 'a', label: 'A' }]}
        onSelect={() => {}}
        emptyText="none"
      />,
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('p')).props.onPress();
    });
    let list = findHost(r.root, byTestId('p-option-a')).parent!;
    while (list.props.style?.position !== 'absolute') list = list.parent!;
    const style = list.props.style;
    expect(style.top).toBe(0);
    expect(style.height).toBe(300 - 4);
    expect(style.justifyContent).toBe('flex-end');
  });
});

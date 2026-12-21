// The one notice strip: tone sets its colours, the whole strip or its own buttons are tappable.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, actSync } from './testUtils/render';
import { Banner } from '../src/components/ui/Banner';
import { lightColors as colors } from '../src/lib/theme';

describe('Banner', () => {
  it('takes its ground from the tone and has no border', () => {
    const r = renderRN(<Banner testID="b" tone="danger" lines={['Mac is offline']} />);
    const style = findHost(r.root, byTestId('b')).props.style;
    expect(style.backgroundColor).toBe(colors.dangerTint);
    expect(style.borderWidth).toBeUndefined();
  });

  it('runs each action from its own button', () => {
    const onPress = vi.fn();
    const r = renderRN(
      <Banner
        testID="b"
        tone="warn"
        dot
        lines={['Reconnecting…']}
        actions={[{ label: 'Diagnose', testID: 'b-act', onPress }]}
      />,
    );
    expect(queryHost(r.root, byTestId('b-dot'))).not.toBeNull();
    actSync(() => findHost(r.root, byTestId('b-act')).props['onPress']());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is one button when given onPress, and not when disabled', () => {
    const onPress = vi.fn();
    const r = renderRN(
      <Banner testID="b" tone="info" lines={['Install Patch 1.2']} onPress={onPress} disabled />,
    );
    expect(findHost(r.root, byTestId('b')).props.disabled).toBe(true);
  });
});

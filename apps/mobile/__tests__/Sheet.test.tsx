// The shared sheet shell: one scrim, one place that clears the system navigation bar, one
// way to dismiss. Every bottom sheet in the app is this component.

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Text } from 'react-native';
import { renderRN, findHost, queryHost, byTestId, actSync } from './testUtils/render';
import { Sheet } from '../src/components/ui/Sheet';
import { Overlay } from '../src/components/ui/Overlay';
import { space } from '../src/lib/theme';
import { __setSafeAreaInsets } from './stubs/safe-area-context';
import { __pressBack } from './stubs/react-native';

afterEach(() => __setSafeAreaInsets({ bottom: 10 }));

describe('Sheet', () => {
  it('pads its bottom past the system navigation bar once', () => {
    __setSafeAreaInsets({ bottom: 48 });
    const r = renderRN(
      <Sheet testID="s" onClose={() => {}}>
        <Text>body</Text>
      </Sheet>,
    );
    const card = findHost(r.root, byTestId('s'));
    expect((card.props['style'] as { paddingBottom: number }).paddingBottom).toBe(space.md + 48);
  });

  it('closes from the scrim, and a tap on the sheet itself does not', () => {
    const onClose = vi.fn();
    const r = renderRN(
      <Sheet testID="s" onClose={onClose}>
        <Text>body</Text>
      </Sheet>,
    );
    actSync(() => findHost(r.root, byTestId('s')).props['onPress']());
    expect(onClose).not.toHaveBeenCalled();
    actSync(() => findHost(r.root, byTestId('s-scrim')).props['onPress']());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('draws nothing while not visible', () => {
    const r = renderRN(
      <Sheet testID="s" onClose={() => {}} visible={false}>
        <Text>body</Text>
      </Sheet>,
    );
    expect(queryHost(r.root, byTestId('s'))).toBeNull();
  });
});

describe('Overlay', () => {
  it('without a Modal, the back button closes it and the scrim closes it', () => {
    const onClose = vi.fn();
    const r = renderRN(
      <Overlay testID="o" name="o" onClose={onClose} place="free" nonModal dim={false}>
        <Text>card</Text>
      </Overlay>,
    );
    actSync(() => __pressBack());
    expect(onClose).toHaveBeenCalledTimes(1);
    actSync(() => findHost(r.root, byTestId('o-scrim')).props['onPress']());
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

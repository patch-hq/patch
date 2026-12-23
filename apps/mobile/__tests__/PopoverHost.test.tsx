// The layer popovers are drawn in, and a real popover through it: over the app, clear of the system bars and
// the keyboard, and gone with the component that opened it.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { Pressable, Text } from 'react-native';
import { __backListenerCount, __pressBack, __setWindowDimensions } from './stubs/react-native';
import {
  actSync,
  byTestId,
  findHost,
  hasText,
  queryHost,
  renderRN,
  update,
} from './testUtils/render';
import { PopoverHost } from '../src/components/ui/PopoverHost';
import { Popover, usePopover } from '../src/components/ui/Popover';

vi.unmock('../src/components/ui/PopoverHost');

function Trigger({ note = 'Hello' }: { note?: string }): React.ReactElement {
  const menu = usePopover();
  return (
    <>
      <Pressable ref={menu.ref} testID="trigger" onPress={menu.open} />
      <Popover of={menu} testID="card" name="test">
        <Text>{note}</Text>
      </Popover>
    </>
  );
}

const app = (child: React.ReactNode, bottom = 10): React.ReactElement => (
  <PopoverHost top={20} bottom={bottom}>
    {child}
  </PopoverHost>
);
const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props['onPress']());

describe('PopoverHost', () => {
  it('draws an open popover between the system bars, and follows the keyboard', () => {
    __setWindowDimensions({ width: 400, height: 800 });
    const r = renderRN(app(<Trigger />));
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
    press(r, 'trigger');
    expect(hasText(findHost(r.root, byTestId('card')), 'Hello')).toBe(true);
    const layer = (): unknown[] =>
      findHost(r.root, (i) => i.props['accessibilityViewIsModal'] === true).props['style'];
    expect(layer()).toContainEqual({ top: 20, bottom: 10 });
    update(r, app(<Trigger />, 310));
    expect(layer()).toContainEqual({ top: 20, bottom: 310 });
  });

  it('shows what its owner renders now, and goes with its owner', () => {
    const r = renderRN(app(<Trigger />));
    press(r, 'trigger');
    update(r, app(<Trigger note="Changed" />));
    expect(hasText(findHost(r.root, byTestId('card')), 'Changed')).toBe(true);
    update(r, app(null));
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
  });

  it('closes on the back button, which is let go of afterwards', () => {
    const r = renderRN(app(<Trigger />));
    press(r, 'trigger');
    expect(__backListenerCount()).toBe(1);
    actSync(() => expect(__pressBack()).toBe(true));
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
    expect(__backListenerCount()).toBe(0);
  });

  it('says so when there is no host to draw in', () => {
    const r = renderRN(<Trigger />);
    expect(() => press(r, 'trigger')).toThrow('a popover needs a PopoverHost above it');
  });
});

// The layer popovers are drawn in, and a real popover through it: over the app, clear of the system bars and
// the keyboard, and gone with the component that opened it.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { Pressable, Text } from 'react-native';
import {
  __backListenerCount,
  __emitKeyboardEvent,
  __pressBack,
  __setWindowDimensions,
} from './stubs/react-native';
import { __setSafeAreaInsets } from './stubs/safe-area-context';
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
import { Sheet } from '../src/components/ui/Sheet';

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

const app = (child: React.ReactNode): React.ReactElement => <PopoverHost>{child}</PopoverHost>;
const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props['onPress']());

describe('PopoverHost', () => {
  it('draws an open popover between the system bars, and follows the keyboard', () => {
    __setWindowDimensions({ width: 400, height: 800 });
    __setSafeAreaInsets({ top: 20, bottom: 10 });
    const r = renderRN(app(<Trigger />));
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
    press(r, 'trigger');
    expect(hasText(findHost(r.root, byTestId('card')), 'Hello')).toBe(true);
    const layer = (): unknown[] =>
      findHost(r.root, (i) => i.props['accessibilityViewIsModal'] === true).props['style'];
    expect(layer()).toContainEqual({ top: 20, bottom: 10 });
    actSync(() => __emitKeyboardEvent('keyboardDidShow', { endCoordinates: { height: 300 } }));
    expect(layer()).toContainEqual({ top: 20, bottom: 300 });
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

  it('opens over a sheet when its control is in the sheet, and back closes it before the sheet', () => {
    const onClose = vi.fn();
    const r = renderRN(
      app(
        <Sheet testID="sheet" onClose={onClose}>
          <Trigger />
        </Sheet>,
      ),
    );
    press(r, 'trigger');
    const modal = findHost(r.root, (i) => i.type === 'Modal');
    expect(queryHost(modal, byTestId('card'))).not.toBeNull();
    const back = (): void =>
      actSync(() => findHost(r.root, (i) => i.type === 'Modal').props['onRequestClose']());
    back();
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    back();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('is closed when its sheet closes, so the sheet reopens without it', () => {
    function Screen({ visible }: { visible: boolean }): React.ReactElement {
      const menu = usePopover();
      return (
        <Sheet testID="sheet" onClose={() => undefined} visible={visible}>
          <Pressable ref={menu.ref} testID="trigger" onPress={menu.open} />
          <Popover of={menu} testID="card" name="test">
            <Text>Hello</Text>
          </Popover>
        </Sheet>
      );
    }
    const r = renderRN(app(<Screen visible />));
    press(r, 'trigger');
    expect(queryHost(r.root, byTestId('card'))).not.toBeNull();
    update(r, app(<Screen visible={false} />));
    update(r, app(<Screen visible />));
    expect(queryHost(r.root, byTestId('card'))).toBeNull();
  });

  it('says so when there is no host to draw in', () => {
    const r = renderRN(<Trigger />);
    expect(() => press(r, 'trigger')).toThrow('a popover needs a PopoverHost above it');
  });
});

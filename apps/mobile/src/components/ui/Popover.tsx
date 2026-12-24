// A floating card attached to the control that opened it: the shell of every menu and picker.
//
//   const menu = usePopover();
//   <Pressable ref={menu.ref} onPress={menu.open} />
//   <Popover of={menu} …>…</Popover>
//
// Where it goes is decided here from where the control is on screen, never by the caller.
import React from 'react';
import {
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ViewInstance,
} from 'react-native';
import { MARGIN, placeBeside, type PopoverPlace, type Rect } from '../../lib/popoverPlace';
import { registerOverlay } from '../../lib/stallWatchdog';
import { fonts, radii, shadows, space, textMin, useTheme } from '../../lib/theme';
import { InPopoverHost } from './PopoverHost';

const MIN_WIDTH = 200;
/** The least width of a list with a search field, so it holds still while its rows are filtered. */
export const SEARCH_LIST_WIDTH = 320;

export interface PopoverControl {
  /** Goes on the control the popover opens from. */
  ref: React.RefObject<ViewInstance | null>;
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

export function usePopover(): PopoverControl {
  const ref = React.useRef<ViewInstance>(null);
  const [isOpen, setOpen] = React.useState(false);
  const open = React.useCallback(() => setOpen(true), []);
  const close = React.useCallback(() => setOpen(false), []);
  return { ref, isOpen, open, close };
}

interface PopoverProps {
  of: PopoverControl;
  testID: string;
  /** What the stall watchdog reports while this is open. */
  name: string;
  dismissLabel?: string;
  minWidth?: number | undefined;
  children: React.ReactNode;
}

export function Popover(props: PopoverProps): React.ReactElement | null {
  if (!props.of.isOpen) return null;
  return (
    <InPopoverHost close={props.of.close}>
      <OpenPopover {...props} />
    </InPopoverHost>
  );
}

const measure = (view: ViewInstance, then: (rect: Rect) => void): void =>
  view.measureInWindow((x, y, width, height) => then({ x, y, width, height }));

function OpenPopover({
  of: control,
  testID,
  name,
  dismissLabel = 'Dismiss',
  minWidth = MIN_WIDTH,
  children,
}: PopoverProps): React.ReactElement {
  const colors = useTheme();
  const area = React.useRef<ViewInstance>(null);
  const [place, setPlace] = React.useState<(PopoverPlace & { minWidth: number }) | null>(null);

  React.useEffect(() => registerOverlay(name), [name]);
  // A sheet that closes takes its popovers with it, but the control can outlive the sheet.
  React.useEffect(() => control.close, [control.close]);
  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      control.close();
      return true;
    });
    return () => sub.remove();
  }, [control.close]);

  // The area is laid out on opening, and again whenever the keyboard or a rotation resizes it, which is
  // also what moves the control.
  const reposition = (_: LayoutChangeEvent): void => {
    if (area.current === null || control.ref.current === null) return;
    const from = control.ref.current;
    measure(area.current, (a) =>
      measure(from, (c) =>
        setPlace({
          ...placeBeside(a, c),
          minWidth: Math.min(Math.max(minWidth, c.width), a.width - 2 * MARGIN),
        }),
      ),
    );
  };

  return (
    <View ref={area} collapsable={false} onLayout={reposition} style={StyleSheet.absoluteFill}>
      <Pressable
        testID={`${testID}-scrim`}
        accessibilityLabel={dismissLabel}
        onPress={control.close}
        style={StyleSheet.absoluteFill}
      />
      {place === null ? null : (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left: MARGIN,
            right: MARGIN,
            ...place.vertical,
            flexDirection: place.side === 'left' ? 'row' : 'row-reverse',
          }}
        >
          <View pointerEvents="none" style={{ flexBasis: place.indent, flexShrink: 1 }} />
          <View
            testID={testID}
            style={{
              flexShrink: 0,
              minWidth: place.minWidth,
              maxWidth: '100%',
              maxHeight: place.maxHeight,
              backgroundColor: colors.paperRaised,
              borderRadius: radii.radius,
              borderWidth: 1,
              borderColor: colors.divider,
              paddingVertical: space.xs,
              overflow: 'hidden',
              ...shadows.popover,
            }}
          >
            {children}
          </View>
        </View>
      )}
    </View>
  );
}

/** A line of text standing in a popover's list: a state, a heading or a hint. */
export function PopoverNote({
  testID,
  tone = 'quiet',
  children,
}: {
  testID?: string;
  tone?: 'quiet' | 'error';
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      style={{
        color: tone === 'error' ? colors.red : colors.ink3,
        fontFamily: fonts.body,
        fontSize: textMin,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
      }}
    >
      {children}
    </Text>
  );
}

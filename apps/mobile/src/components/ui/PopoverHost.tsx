// Where popovers are drawn: over everything else in the window their control is in, in the part of it left clear
// by the status bar, the navigation bar and the keyboard. The app has one, and so has each sheet and dialog.
// A popover is not a Modal itself: that is a window of its own, and on Android showing
// one takes focus from the window beneath and drops its keyboard. So does hiding the app from a screen
// reader (`no-hide-descendants`), which is why it is not hidden while a popover is open.
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCoveredBottom } from '../../lib/keyboardInset';

interface Shown {
  node: React.ReactNode;
  close: () => void;
}
type Show = (id: string, shown: Shown | null) => void;

export interface PopoverLayer {
  /** Closes the popover opened last; false when none is open. */
  closeTop: () => boolean;
}

const ShowContext = React.createContext<Show | null>(null);

export function PopoverHost({
  ref,
  children,
}: {
  ref?: React.Ref<PopoverLayer>;
  children: React.ReactNode;
}): React.ReactElement {
  const { top } = useSafeAreaInsets();
  const bottom = useCoveredBottom();
  const [open, setOpen] = React.useState<ReadonlyMap<string, Shown>>(new Map());
  React.useImperativeHandle(ref, () => ({
    closeTop: () => {
      const last = [...open.values()].at(-1);
      last?.close();
      return last !== undefined;
    },
  }));
  const show = React.useCallback<Show>(
    (id, shown) =>
      setOpen((was) => {
        const next = new Map(was);
        if (shown === null) next.delete(id);
        else next.set(id, shown);
        return next;
      }),
    [],
  );
  return (
    <ShowContext.Provider value={show}>
      {children}
      {[...open].map(([id, { node }]) => (
        <View
          key={id}
          accessibilityViewIsModal
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, { top, bottom }]}
        >
          {node}
        </View>
      ))}
    </ShowContext.Provider>
  );
}

/** Draws its children in the PopoverHost, for as long as it is mounted. */
export function InPopoverHost({
  close,
  children,
}: {
  close: () => void;
  children: React.ReactNode;
}): null {
  const show = React.useContext(ShowContext);
  if (show === null) throw new Error('a popover needs a PopoverHost above it');
  const id = React.useId();
  React.useLayoutEffect(() => show(id, { node: children, close }), [show, id, children, close]);
  React.useLayoutEffect(() => () => show(id, null), [show, id]);
  return null;
}

// Where popovers are drawn: over everything else in the app's own window, in the part of it left clear by
// the status bar, the navigation bar and the keyboard. A Modal is a window of its own, and on Android showing
// one takes focus from the window beneath and drops its keyboard. So does hiding the app from a screen
// reader (`no-hide-descendants`), which is why it is not hidden while a popover is open.
import React from 'react';
import { StyleSheet, View } from 'react-native';

type Show = (id: string, node: React.ReactNode) => void;

const ShowContext = React.createContext<Show | null>(null);

export function PopoverHost({
  top,
  bottom,
  children,
}: {
  /** What the system covers at each end of the window. */
  top: number;
  bottom: number;
  children: React.ReactNode;
}): React.ReactElement {
  const [nodes, setNodes] = React.useState<ReadonlyMap<string, React.ReactNode>>(new Map());
  const show = React.useCallback<Show>(
    (id, node) =>
      setNodes((was) => {
        const next = new Map(was);
        if (node === null) next.delete(id);
        else next.set(id, node);
        return next;
      }),
    [],
  );
  return (
    <ShowContext.Provider value={show}>
      {children}
      {[...nodes].map(([id, node]) => (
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
export function InPopoverHost({ children }: { children: React.ReactNode }): null {
  const show = React.useContext(ShowContext);
  if (show === null) throw new Error('a popover needs a PopoverHost above it');
  const id = React.useId();
  React.useLayoutEffect(() => show(id, children), [show, id, children]);
  React.useLayoutEffect(() => () => show(id, null), [show, id]);
  return null;
}

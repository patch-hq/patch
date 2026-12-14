// Long-press drag in the Tasks grouping (spec/15 § Tasks grouping → Moving
// things). No gesture library: this app's gestures are PanResponder + Animated
// (gesture-handler and reanimated are not linked), so the drag has to ship OTA.
//
//   - A row's long-press only ARMS a drag (`armDrag`); the sheet it used to open
//     waits for the finger to lift (`endTouch`), so a long-press that never moves
//     still opens the sheet.
//   - The list's wrapper (`useTaskDragLayer`) captures the touch once an armed
//     finger moves. It lives outside the FlatList so scrolling far enough to
//     recycle the dragged row cannot lose the gesture.
//   - Every row is wrapped in a `DragZone` that reports its window rect on layout;
//     `lib/taskDrop.ts` turns the finger's place in the list into a target and op.
//   - Near the top or bottom edge a timer scrolls the list under the finger.

import React from 'react';
import { Animated, PanResponder, Text, View, type FlatList } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import {
  autoScrollStep,
  resolveDrop,
  shiftZones,
  slotAnchor,
  SLOT_H,
  type DragSubject,
  type Zone,
} from '../../lib/taskDrop';
import { fonts, space, useTheme } from '../../lib/theme';
import { useTaskDragStore } from '../../stores/taskDragStore';
import { useTasksStore } from '../../stores/tasksStore';

interface Armed {
  subject: DragSubject;
  label: string;
  /** What a long-press that never moves does (the row's sheet). */
  openSheet: () => void;
}

interface Entry {
  zone: Zone;
  measure: (force: boolean) => void;
}

/** How far the finger moves after the long-press before it becomes a drag. */
const MOVE_SLOP = 6;
const GHOST_H = 52;

let armed: Armed | null = null;
let enabled = false;
const zones = new Map<string, Entry>();
// List geometry, in window coordinates, and the scroll position.
let listTop = 0;
let listH = 0;
let contentH = 0;
let scrollY = 0;
let fingerY = 0;
/** Content-y where the open slot starts (zones at or below it sit one slot lower). */
let slotY: number | null = null;

/** A row's long-press: wait to see whether the finger moves. */
export function armDrag(a: Armed): void {
  if (!enabled) return void a.openSheet();
  armed = a;
  // Android's list takes a vertical move for a scroll before JS sees it, unless scrolling is off.
  useTaskDragStore.getState().setArmed(true);
}

function disarm(): void {
  armed = null;
  useTaskDragStore.getState().setArmed(false);
}

/** The finger lifted on a row: an armed press that never became a drag opens its sheet. */
export function endTouch(): void {
  if (armed === null || useTaskDragStore.getState().drag !== null) return;
  const a = armed;
  disarm();
  a.openSheet();
}

function cancelTouch(): void {
  if (useTaskDragStore.getState().drag === null) disarm();
}

/** Wraps one row of the list: reports where it is and ends a long-press. */
export function DragZone({
  zoneKey,
  kind,
  areaId,
  taskId,
  children,
}: {
  zoneKey: string;
  kind: Zone['kind'];
  areaId?: string;
  taskId?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = React.useRef<React.ComponentRef<typeof View>>(null);
  const measure = React.useCallback(
    (force: boolean): void => {
      const node = ref.current as unknown as {
        measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
      } | null;
      node?.measureInWindow?.((_x, pageY, _w, h) => {
        const known = zones.get(zoneKey);
        const dragging = useTaskDragStore.getState().drag !== null;
        // Mid-drag the list is relaid out around the slot: a row already known keeps its
        // slot-free place, and a row that mounts now is read back to slot-free.
        if (dragging && !force && known !== undefined) return;
        let y = pageY - listTop + scrollY;
        if (dragging && !force && slotY !== null && y >= slotY + SLOT_H) y -= SLOT_H;
        const zone: Zone = {
          key: zoneKey,
          kind,
          y,
          h,
          ...(areaId === undefined ? {} : { areaId }),
          ...(taskId === undefined ? {} : { taskId }),
        };
        zones.set(zoneKey, { zone, measure });
      });
    },
    [zoneKey, kind, areaId, taskId],
  );
  React.useEffect(
    () => () => {
      zones.delete(zoneKey);
    },
    [zoneKey],
  );
  return (
    <View
      ref={ref}
      onLayout={() => measure(false)}
      onTouchEnd={endTouch}
      onTouchCancel={cancelTouch}
    >
      {children}
    </View>
  );
}

function resolveNow(): void {
  const store = useTaskDragStore.getState();
  if (store.drag === null) return;
  const { areas, tasks } = useTasksStore.getState();
  const base = [...zones.values()].map((e) => e.zone);
  const r = resolveDrop(store.drag.subject, fingerY - listTop + scrollY, shiftZones(base, slotY), {
    areas,
    tasks,
  });
  store.setTarget(r?.target ?? null, r?.op ?? null);
  slotY = slotAnchor(r?.target ?? null, base);
}

/** Lets the Chats tab say whether dragging is on (it is off while a search or filter narrows the list). */
export function setDragEnabled(on: boolean): void {
  enabled = on;
  if (!on && armed !== null) disarm();
}

/** Test seam: forget every measured row and any armed press. */
export function __resetTaskDrag(): void {
  armed = null;
  enabled = false;
  zones.clear();
  slotY = null;
  scrollY = 0;
  useTaskDragStore.getState().end();
}

/** The wrapper, props and overlay the Chats tab puts around its FlatList. */
export function useTaskDragLayer<T>(): {
  wrap: (list: React.ReactElement) => React.ReactElement;
  listProps: {
    ref: React.RefObject<FlatList<T> | null>;
    onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => void;
    scrollEventThrottle: number;
    onContentSizeChange: (w: number, h: number) => void;
    scrollEnabled: boolean;
  };
} {
  const colors = useTheme();
  const listRef = React.useRef<FlatList<T>>(null);
  const boxRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const [ghostY] = React.useState(() => new Animated.Value(0));
  const timer = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const dragging = useTaskDragStore((s) => s.drag !== null);
  const label = useTaskDragStore((s) => s.drag?.label ?? '');
  const edge = useTaskDragStore((s) => s.edge);
  const pressArmed = useTaskDragStore((s) => s.armed);

  const measureBox = React.useCallback((): void => {
    const node = boxRef.current as unknown as {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    } | null;
    node?.measureInWindow?.((_x, y, _w, h) => {
      listTop = y;
      listH = h;
    });
  }, []);

  const stop = React.useCallback((): void => {
    if (timer.current !== null) clearInterval(timer.current);
    timer.current = null;
    armed = null;
    slotY = null;
    useTaskDragStore.getState().end();
  }, []);

  const [pan] = React.useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponderCapture: (_e, g) =>
        enabled && armed !== null && (Math.abs(g.dx) > MOVE_SLOP || Math.abs(g.dy) > MOVE_SLOP),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (_e, g) => {
        const a = armed;
        if (a === null) return;
        measureBox();
        slotY = null;
        for (const entry of zones.values()) entry.measure(true);
        fingerY = g.moveY;
        ghostY.setValue(g.moveY - listTop - GHOST_H / 2);
        useTaskDragStore.getState().begin(a.subject, a.label);
        timer.current = setInterval(() => {
          const store = useTaskDragStore.getState();
          const step = autoScrollStep(fingerY, listTop, listTop + listH);
          store.setEdge(step < 0 ? 'top' : step > 0 ? 'bottom' : null);
          if (step === 0) return;
          const next = Math.max(0, Math.min(Math.max(0, contentH - listH), scrollY + step));
          if (next === scrollY) return;
          scrollY = next;
          listRef.current?.scrollToOffset({ offset: next, animated: false });
          resolveNow();
        }, 16);
      },
      onPanResponderMove: (_e, g) => {
        fingerY = g.moveY;
        ghostY.setValue(g.moveY - listTop - GHOST_H / 2);
        resolveNow();
      },
      onPanResponderRelease: () => {
        const op = useTaskDragStore.getState().drag?.op ?? null;
        stop();
        if (op !== null) useTasksStore.getState().send(op);
      },
      onPanResponderTerminate: stop,
    }),
  );
  React.useEffect(() => stop, [stop]);

  const band = (at: 'top' | 'bottom'): React.ReactElement => (
    <View
      testID={`drag-edge-${at}`}
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        [at]: 0,
        height: 64,
        alignItems: 'center',
        justifyContent: at === 'top' ? 'flex-start' : 'flex-end',
        paddingVertical: 4,
        backgroundColor: `${colors.leaf}33`,
        [at === 'top' ? 'borderTopWidth' : 'borderBottomWidth']: 3,
        borderColor: colors.leaf,
      }}
    >
      {at === 'top' ? (
        <ChevronUp size={22} color={colors.leaf} />
      ) : (
        <ChevronDown size={22} color={colors.leaf} />
      )}
    </View>
  );

  const wrap = (list: React.ReactElement): React.ReactElement => (
    <View ref={boxRef} onLayout={measureBox} style={{ flex: 1 }} {...pan.panHandlers}>
      {list}
      {edge === null ? null : band(edge)}
      {dragging ? (
        <Animated.View
          testID="drag-ghost"
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: space.md,
            right: space.md,
            top: 0,
            height: GHOST_H,
            justifyContent: 'center',
            paddingHorizontal: space.lg,
            borderRadius: 12,
            borderWidth: 1.5,
            borderColor: colors.leaf,
            backgroundColor: colors.paperRaised,
            elevation: 10,
            shadowColor: colors.ink,
            shadowOpacity: 0.25,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 8 },
            transform: [{ translateY: ghostY }, { scale: 1.03 }, { rotate: '-1.5deg' }],
          }}
        >
          <Text
            numberOfLines={1}
            style={{ fontFamily: fonts.bodyBold, fontSize: 16, color: colors.ink }}
          >
            {label}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );

  return {
    wrap,
    listProps: {
      ref: listRef,
      onScroll: (e) => {
        scrollY = e.nativeEvent.contentOffset.y;
      },
      scrollEventThrottle: 16,
      onContentSizeChange: (_w, h) => {
        contentH = h;
      },
      scrollEnabled: !dragging && !pressArmed,
    },
  };
}

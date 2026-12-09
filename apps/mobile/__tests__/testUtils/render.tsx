// Shared rendering harness for screen/component tests, built directly on
// react-test-renderer (no @testing-library/react-native — the react-native
// stub isn't a real host environment, so react-test-renderer's own
// tree-walking API, restricted to HOST (string-typed) instances, is enough).
//
// Restricting queries to host instances matters: several stub intrinsics
// (Pressable, TextInput) are themselves composite components wrapping a host
// node of the same name, and both receive the same passthrough props (e.g.
// accessibilityLabel) — searching over every instance would match both and
// make `findByProps`-style lookups ambiguous. Host-only search always finds
// exactly the one leaf node a real RN inspection tool would show.

import React from 'react';
import { afterEach } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';

// A tree a test leaves mounted keeps its store subscriptions and effects live
// into the next test and answers its store updates, so every tree made here is
// unmounted after the test, as testing-library does.
const mounted = new Set<ReactTestRenderer>();
afterEach(() => {
  act(() => {
    for (const r of mounted) r.unmount();
  });
  mounted.clear();
});

export function renderRN(element: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  mounted.add(renderer);
  return renderer;
}

/**
 * Like `renderRN`, but supplies a `createNodeMock` so a host component's ref
 * (e.g. `ScrollView`/`FlatList`/`TextInput`) resolves to a real object instead
 * of `null` — needed only when a test exercises code that calls a method off
 * that ref (react-test-renderer does not auto-populate host refs).
 */
export function renderRNWithNodeMock(
  element: React.ReactElement,
  createNodeMock: (element: React.ReactElement) => unknown,
): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element, { createNodeMock });
  });
  mounted.add(renderer);
  return renderer;
}

export function update(renderer: ReactTestRenderer, element: React.ReactElement): void {
  act(() => {
    renderer.update(element);
  });
}

export function actSync(fn: () => void): void {
  act(fn);
}

export async function actAsync(fn: () => void | Promise<void>): Promise<void> {
  await act(async () => {
    await fn();
  });
}

/** Flush pending microtasks/timers inside `act`, without changing anything. */
export async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

type Predicate = (i: ReactTestInstance) => boolean;

const actWrapped = new WeakMap<object, unknown>();

/**
 * Make a host instance's function props (`onPress`, `onChangeText`...) run inside `act`, as a real
 * event does: React 19 no longer flushes an update that is set outside `act` synchronously.
 * Instances are cached per fiber, so the same one is patched once and keeps its identity.
 */
function withActHandlers(instance: ReactTestInstance): ReactTestInstance {
  if (actWrapped.has(instance)) return instance;
  actWrapped.set(instance, true);
  const original = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(instance), 'props')!;
  const wrappers = new WeakMap<object, unknown>();
  const wrap = (fn: (...args: unknown[]) => unknown): unknown => {
    if (!wrappers.has(fn)) {
      wrappers.set(fn, (...args: unknown[]): unknown => {
        let result: unknown;
        act(() => {
          result = fn(...args);
        });
        return result;
      });
    }
    return wrappers.get(fn);
  };
  Object.defineProperty(instance, 'props', {
    get() {
      const props = original.get!.call(instance) as ReactTestInstance['props'];
      return Object.fromEntries(
        Object.entries(props).map(([key, value]) => [
          key,
          typeof value === 'function' ? wrap(value as (...args: unknown[]) => unknown) : value,
        ]),
      );
    },
  });
  return instance;
}

export function findHost(root: ReactTestInstance, predicate: Predicate): ReactTestInstance {
  const matches = root.findAll((i) => typeof i.type === 'string' && predicate(i));
  if (matches.length !== 1) {
    throw new Error(`findHost: expected exactly 1 match, found ${matches.length}`);
  }
  return withActHandlers(matches[0]!);
}

export function queryHost(root: ReactTestInstance, predicate: Predicate): ReactTestInstance | null {
  const match = root.findAll((i) => typeof i.type === 'string' && predicate(i))[0];
  return match ? withActHandlers(match) : null;
}

export function findAllHost(root: ReactTestInstance, predicate: Predicate): ReactTestInstance[] {
  return root.findAll((i) => typeof i.type === 'string' && predicate(i)).map(withActHandlers);
}

export const byLabel =
  (label: string): Predicate =>
  (i) =>
    i.props['accessibilityLabel'] === label;

export const byTestId =
  (id: string): Predicate =>
  (i) =>
    i.props['testID'] === id;

export const byType =
  (type: string): Predicate =>
  (i) =>
    i.type === type;

/** Flattened text content of a subtree — walks every 'Text'/'Markdown' host node. */
export function textOf(i: ReactTestInstance): string {
  let out = '';
  const visit = (node: ReactTestInstance): void => {
    if (typeof node.type === 'string' && (node.type === 'Text' || node.type === 'Markdown')) {
      for (const child of node.children) {
        if (typeof child === 'string') out += child;
      }
    }
    for (const child of node.children) {
      if (typeof child !== 'string') visit(child);
    }
  };
  visit(i);
  return out;
}

/** True if any 'Text'/'Markdown' node in the subtree contains `needle`. */
export function hasText(root: ReactTestInstance, needle: string): boolean {
  return textOf(root).includes(needle);
}

/** Let promise continuations settle inside `act`; unlike `flush` it needs no timers, so it works under fake ones. */
export async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

/**
 * Pick an item from the composer's + menu (spec/15 § Composer): camera,
 * image, file or sketch. Calls the menu's own `onSelect`, as a tap on the row
 * would, without needing the menu open first.
 */
export function pickFromAddMenu(
  root: ReactTestInstance,
  id: 'camera' | 'image' | 'file' | 'sketch',
): void {
  const menus = root.findAll(
    (i) =>
      typeof i.type !== 'string' &&
      Array.isArray(i.props['items']) &&
      (i.props['items'] as { testID?: string }[]).some((it) => it.testID === `add-menu-${id}`),
  );
  if (menus.length === 0) throw new Error('pickFromAddMenu: no + menu rendered');
  (menus[0]!.props['onSelect'] as (id: string) => void)(id);
}

/** A touch lands on every row, as it does before a swipe: the swipe trays mount then. */
export function touchRows(root: ReactTestInstance): void {
  actSync(() => {
    for (const surface of findAllHost(root, byTestId('chat-row-surface'))) {
      surface.props.onTouchStart();
    }
  });
}

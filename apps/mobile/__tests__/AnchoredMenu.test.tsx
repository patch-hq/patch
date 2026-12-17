// Render coverage for the anchored kebab dropdown (spec/15 § Chat detail).
// Deliberately NOT a centre-screen Alert — pins: (1) the Modal only mounts
// content when visible, (2) it positions off the safe-area top inset,
// (3) tap-outside-to-dismiss, (4) selecting an item dismisses THEN selects,
// (5) destructive items render red, non-destructive render ink, and (6) the
// per-item pressed-style branch (accentTint while pressed, transparent
// otherwise) is exercised via onPressIn/onPressOut.

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byLabel,
  byTestId,
  hasText,
  actSync,
  update,
} from './testUtils/render';
import { AnchoredMenu, type AnchoredMenuItem } from '../src/components/AnchoredMenu';
import { Check } from 'lucide-react-native';
import { lightColors as colors } from '../src/lib/theme';
import { __setSafeAreaInsets } from './stubs/safe-area-context';
import { __pressBack, __backListenerCount, __setWindowDimensions } from './stubs/react-native';

const items: AnchoredMenuItem[] = [
  { id: 'archive', label: 'Archive chat' },
  { id: 'delete', label: 'Delete chat', destructive: true },
];

afterEach(() => {
  __setSafeAreaInsets({ top: 20 });
});

describe('AnchoredMenu — visibility', () => {
  it('mounts no content while invisible (real RN Modal semantics)', () => {
    const r = renderRN(
      <AnchoredMenu visible={false} items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    expect(r.toJSON()).toBeNull();
    expect(queryHost(r.root, byLabel('Dismiss menu'))).toBeNull();
  });

  it('mounts the backdrop + card once visible', () => {
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    expect(findHost(r.root, byLabel('Dismiss menu'))).toBeDefined();
    expect(hasText(r.root, 'Archive chat')).toBe(true);
    expect(hasText(r.root, 'Delete chat')).toBe(true);
  });
});

describe('AnchoredMenu — positioning', () => {
  it('anchors the card top = safe-area inset top + 52', () => {
    __setSafeAreaInsets({ top: 44 });
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    const card = findHost(
      r.root,
      (i) => i.type === 'View' && i.props.style.position === 'absolute',
    );
    expect(card.props.style.top).toBe(44 + 52);
  });
});

describe('AnchoredMenu — anchored to a control', () => {
  it('drops from under the control, right-aligned with it, and is capped from there', () => {
    __setSafeAreaInsets({ top: 40, bottom: 20 });
    __setWindowDimensions({ width: 400, height: 800 });
    const r = renderRN(
      <AnchoredMenu
        visible
        anchorTo={{ x: 200, y: 60, width: 32, height: 32 }}
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
      />,
    );
    const card = findHost(r.root, byTestId('anchored-menu-card'));
    expect(card.props.style.top).toBe(60 + 32 + 8);
    expect(card.props.style.right).toBe(400 - 200 - 32);
    expect(card.props.style.maxHeight).toBe(800 - 100 - 20 - 12);
  });

  it('never runs off the screen edge for a control at the far right', () => {
    __setWindowDimensions({ width: 400 });
    const r = renderRN(
      <AnchoredMenu
        visible
        anchorTo={{ x: 380, y: 60, width: 32, height: 32 }}
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(findHost(r.root, byTestId('anchored-menu-card')).props.style.right).toBe(12);
  });

  it('is as wide as its longest label needs, up to the screen edge, and a label stays on one line', () => {
    __setWindowDimensions({ width: 400 });
    const r = renderRN(
      <AnchoredMenu
        visible
        anchorTo={{ x: 200, y: 60, width: 32, height: 32 }}
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
      />,
    );
    const card = findHost(r.root, byTestId('anchored-menu-card'));
    expect(card.props.style.maxWidth).toBe(400 - (400 - 200 - 32) - 12);
    expect(card.props.style.width).toBeUndefined();
    const labels = r.root.findAll((i) => i.type === 'Text' && i.props.numberOfLines === 1);
    expect(labels.length).toBeGreaterThan(0);
  });
});

describe('AnchoredMenu — long menus', () => {
  it('caps the card at the window minus its anchor and the far inset, and scrolls its items', () => {
    __setSafeAreaInsets({ top: 40, bottom: 20 });
    __setWindowDimensions({ height: 800 });
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    const card = findHost(r.root, byTestId('anchored-menu-card'));
    expect(card.props.style.maxHeight).toBe(800 - (40 + 52) - 20 - 12);
    expect(hasText(findHost(card, byTestId('anchored-menu-scroll')), 'Delete chat')).toBe(true);
  });

  it('a bottom-anchored menu is capped against the top inset instead', () => {
    __setSafeAreaInsets({ top: 40, bottom: 20 });
    __setWindowDimensions({ height: 800 });
    const r = renderRN(
      <AnchoredMenu
        visible
        placement="bottom"
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
      />,
    );
    const card = findHost(r.root, byTestId('anchored-menu-card'));
    expect(card.props.style.maxHeight).toBe(800 - (20 + 48 + 12) - 40 - 12);
  });
});

describe('AnchoredMenu — dismiss / select', () => {
  it('tapping the backdrop dismisses without selecting', () => {
    const onSelect = vi.fn();
    const onDismiss = vi.fn();
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={onSelect} onDismiss={onDismiss} />,
    );
    findHost(r.root, byLabel('Dismiss menu')).props.onPress();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('tapping an item dismisses THEN selects that item id, in that order', () => {
    const calls: string[] = [];
    const onSelect = vi.fn((id: string) => calls.push(`select:${id}`));
    const onDismiss = vi.fn(() => calls.push('dismiss'));
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={onSelect} onDismiss={onDismiss} />,
    );
    const [archiveItem] = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem');
    archiveItem!.props.onPress();
    expect(calls).toEqual(['dismiss', 'select:archive']);
  });
});

describe('AnchoredMenu — item styling', () => {
  it('renders a destructive item in red and a normal item in ink', () => {
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    const menuItems = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem');
    expect(menuItems.length).toBe(2);
    const archiveText = menuItems[0]!.findByType('Text' as unknown as string);
    const deleteText = menuItems[1]!.findByType('Text' as unknown as string);
    expect(archiveText.props.style.color).toBe(colors.ink);
    expect(deleteText.props.style.color).toBe(colors.red);
  });

  it('resolves the pressed-style branch: accentTint while pressed, transparent otherwise', () => {
    const onSelect = vi.fn();
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={onSelect} onDismiss={() => {}} />,
    );
    const menuItem = (): ReturnType<typeof findAllHost>[number] =>
      findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem')[0]!;
    expect(menuItem().props.style.backgroundColor).toBe('transparent');
    actSync(() => menuItem().props.onPressIn());
    expect(menuItem().props.style.backgroundColor).toBe(colors.accentTint);
    actSync(() => menuItem().props.onPressOut());
    expect(menuItem().props.style.backgroundColor).toBe('transparent');
    // Pressing (onPress) fires the item's own handler: dismiss then select.
    menuItem().props.onPress();
    expect(onSelect).toHaveBeenCalledWith('archive');
  });
});

// Composer's permission padlock (placement="bottom") skips <Modal>: on
// Android it unconditionally steals window focus right after showing, which
// drops whatever keyboard was open underneath (Todoist 6hfvvHWp6QqVjjQ6).
describe('AnchoredMenu — nonModal (composer padlock)', () => {
  // The back-press listener lives for as long as the component is mounted
  // (__backListenerCount reads a module-level list the stub never resets) —
  // unmount after each case so the next one starts from zero.
  const mounted: Array<ReturnType<typeof renderRN>> = [];
  afterEach(() => {
    for (const r of mounted.splice(0)) actSync(() => r.unmount());
  });

  it('renders nothing while invisible, with no back-press listener registered', () => {
    const r = renderRN(
      <AnchoredMenu
        visible={false}
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
        placement="bottom"
        nonModal
      />,
    );
    expect(r.toJSON()).toBeNull();
    expect(__backListenerCount()).toBe(0);
  });

  it('mounts the backdrop + card once visible, without a Modal host node', () => {
    const r = renderRN(
      <AnchoredMenu
        visible
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
        placement="bottom"
        nonModal
      />,
    );
    mounted.push(r);
    expect(queryHost(r.root, (i) => i.type === 'Modal')).toBeNull();
    expect(findHost(r.root, byLabel('Dismiss menu'))).toBeDefined();
    expect(hasText(r.root, 'Archive chat')).toBe(true);
  });

  it('the Android hardware back button dismisses it, consuming the press', () => {
    const onDismiss = vi.fn();
    const r = renderRN(
      <AnchoredMenu
        visible
        items={items}
        onSelect={() => {}}
        onDismiss={onDismiss}
        placement="bottom"
        nonModal
      />,
    );
    mounted.push(r);
    expect(__backListenerCount()).toBe(1);
    const consumed = __pressBack();
    expect(consumed).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('unregisters the back-press listener once dismissed', () => {
    const r = renderRN(
      <AnchoredMenu
        visible
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
        placement="bottom"
        nonModal
      />,
    );
    mounted.push(r);
    expect(__backListenerCount()).toBe(1);
    update(
      r,
      <AnchoredMenu
        visible={false}
        items={items}
        onSelect={() => {}}
        onDismiss={() => {}}
        placement="bottom"
        nonModal
      />,
    );
    expect(__backListenerCount()).toBe(0);
  });
});

describe('AnchoredMenu — label alignment', () => {
  const widthOf = (r: ReturnType<typeof renderRN>, label: string): unknown[] =>
    findAllHost(r.root, byLabel(label))[0]!
      .findAll((n) => (n.props.style as { width?: number } | undefined)?.width === 18)
      .map((n) => n.props.style);

  it('an item without an icon reserves the icon column when its neighbours have one', () => {
    const r = renderRN(
      <AnchoredMenu
        visible
        items={[
          { id: 'a', label: 'With', icon: Check },
          { id: 'b', label: 'Without' },
        ]}
        onSelect={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(widthOf(r, 'Without').length).toBeGreaterThan(0);
  });

  it('adds no spacer when no item has an icon', () => {
    const r = renderRN(
      <AnchoredMenu visible items={items} onSelect={() => {}} onDismiss={() => {}} />,
    );
    expect(widthOf(r, 'Archive chat')).toEqual([]);
  });
});

// The menu's rows: selecting dismisses first, destructive and pressed styles, and labels lined up past icons.

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderRN, findHost, findAllHost, byLabel, actSync } from './testUtils/render';
import { AnchoredMenu, type AnchoredMenuItem } from '../src/components/AnchoredMenu';
import { openedPopover as opened } from './testUtils/popover';
import { Check } from 'lucide-react-native';
import { lightColors as colors } from '../src/lib/theme';

const items: AnchoredMenuItem[] = [
  { id: 'archive', label: 'Archive chat' },
  { id: 'delete', label: 'Delete chat', destructive: true },
];

describe('AnchoredMenu — dismiss / select', () => {
  it('tapping the backdrop dismisses without selecting', () => {
    const onSelect = vi.fn();
    const onDismiss = vi.fn();
    const r = renderRN(<AnchoredMenu of={opened(onDismiss)} items={items} onSelect={onSelect} />);
    findHost(r.root, byLabel('Dismiss menu')).props.onPress();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('tapping an item dismisses THEN selects that item id, in that order', () => {
    const calls: string[] = [];
    const onSelect = vi.fn((id: string) => calls.push(`select:${id}`));
    const onDismiss = vi.fn(() => calls.push('dismiss'));
    const r = renderRN(<AnchoredMenu of={opened(onDismiss)} items={items} onSelect={onSelect} />);
    const [archiveItem] = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem');
    archiveItem!.props.onPress();
    expect(calls).toEqual(['dismiss', 'select:archive']);
  });
});

describe('AnchoredMenu — item styling', () => {
  it('renders a destructive item in red and a normal item in ink', () => {
    const r = renderRN(<AnchoredMenu of={opened()} items={items} onSelect={() => {}} />);
    const menuItems = findAllHost(r.root, (i) => i.props.accessibilityRole === 'menuitem');
    expect(menuItems.length).toBe(2);
    const archiveText = menuItems[0]!.findByType('Text' as unknown as string);
    const deleteText = menuItems[1]!.findByType('Text' as unknown as string);
    expect(archiveText.props.style.color).toBe(colors.ink);
    expect(deleteText.props.style.color).toBe(colors.red);
  });

  it('resolves the pressed-style branch: accentTint while pressed, transparent otherwise', () => {
    const onSelect = vi.fn();
    const r = renderRN(<AnchoredMenu of={opened()} items={items} onSelect={onSelect} />);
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

describe('AnchoredMenu — label alignment', () => {
  const widthOf = (r: ReturnType<typeof renderRN>, label: string): unknown[] =>
    findAllHost(r.root, byLabel(label))[0]!
      .findAll((n) => (n.props.style as { width?: number } | undefined)?.width === 18)
      .map((n) => n.props.style);

  it('an item without an icon reserves the icon column when its neighbours have one', () => {
    const r = renderRN(
      <AnchoredMenu
        of={opened()}
        items={[
          { id: 'a', label: 'With', icon: Check },
          { id: 'b', label: 'Without' },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(widthOf(r, 'Without').length).toBeGreaterThan(0);
  });

  it('adds no spacer when no item has an icon', () => {
    const r = renderRN(<AnchoredMenu of={opened()} items={items} onSelect={() => {}} />);
    expect(widthOf(r, 'Archive chat')).toEqual([]);
  });
});

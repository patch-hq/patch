// Helpers for tests of the chat status strip and its sheet.
import type { ReactTestRenderer } from 'react-test-renderer';
import { actSync, byTestId, findAllHost, findHost, queryHost } from './render';

/** Tap a chip that opens the sheet (the first that is not an artifact), or the one named. */
export function openSheet(r: ReactTestRenderer, chipId?: string): void {
  const chip =
    chipId !== undefined
      ? findHost(r.root, byTestId(`status-chip-${chipId}`))
      : findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('status-chip-')).find(
          (i) => i.props.accessibilityLabel !== undefined,
        )!;
  actSync(() => chip.props.onPress());
}

/** Tap a sheet row (by its status item testID, e.g. `status-goal`) to expand it. */
export function tapRow(r: ReactTestRenderer, rowTestId: string): void {
  actSync(() => findHost(r.root, byTestId(`${rowTestId}-open`)).props.onPress());
}

/** Open the sheet at a row's own chip, which expands it; a row without one is opened from the first chip, then tapped. */
export function openRow(r: ReactTestRenderer, rowTestId: string): void {
  const chip = rowTestId.replace(/^status-/, '');
  if (queryHost(r.root, byTestId('status-sheet')) !== null) tapRow(r, rowTestId);
  else if (queryHost(r.root, byTestId(`status-chip-${chip}`)) !== null) openSheet(r, chip);
  else {
    openSheet(r);
    tapRow(r, rowTestId);
  }
}

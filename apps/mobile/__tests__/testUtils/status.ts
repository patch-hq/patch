// Helpers for tests of the chat status line and its sheet.
import type { ReactTestRenderer } from 'react-test-renderer';
import { actSync, byTestId, findHost, queryHost } from './render';

/** Tap the slim status line, opening the sheet. */
export function openSheet(r: ReactTestRenderer): void {
  actSync(() => findHost(r.root, byTestId('status-line')).props.onPress());
}

/** Tap a sheet row (by its status item testID, e.g. `status-goal`) to expand it. */
export function tapRow(r: ReactTestRenderer, rowTestId: string): void {
  actSync(() => findHost(r.root, byTestId(`${rowTestId}-open`)).props.onPress());
}

/** Open the sheet, then a row. */
export function openRow(r: ReactTestRenderer, rowTestId: string): void {
  if (queryHost(r.root, byTestId('status-sheet')) === null) openSheet(r);
  tapRow(r, rowTestId);
}

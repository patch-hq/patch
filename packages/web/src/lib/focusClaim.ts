/** Elements that own the cursor once focused. Auto-focus must not steal from them; a sidebar chat row is deliberately absent. */
const FOCUS_CLAIMED_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="dialog"]',
  '[role="menu"]',
  '.permission',
  '.decision',
].join(', ');

export function focusIsClaimed(): boolean {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  return el.closest(FOCUS_CLAIMED_SELECTOR) !== null;
}

// macOS Secure Keyboard Entry follows the focused password field. Chromium keeps
// it on when that field is removed from the page while still focused (a modal or
// settings route closing), and other apps then can't see keystrokes until Patch
// quits. Watch for a focused password field leaving the DOM and move focus
// through a throwaway text input so Chromium sees the text-input type change.

function isPassword(el: unknown): el is HTMLInputElement {
  return el instanceof HTMLInputElement && el.type === 'password';
}

/** Reset the text-input state Chromium holds after a focused password field vanished. */
export function resetTextInputState(doc: Document): void {
  const probe = doc.createElement('input');
  probe.type = 'text';
  probe.setAttribute('aria-hidden', 'true');
  probe.tabIndex = -1;
  probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  doc.body.appendChild(probe);
  probe.focus();
  probe.blur();
  probe.remove();
}

/** Install once; returns the uninstall function. */
export function installSecureInputGuard(doc: Document = document): () => void {
  let tracked: HTMLInputElement | null = null;
  const onFocusIn = (e: Event): void => {
    tracked = isPassword(e.target) ? e.target : null;
  };
  const onFocusOut = (e: Event): void => {
    if (tracked && e.target === tracked && tracked.isConnected) tracked = null;
  };
  const mo = new MutationObserver(() => {
    if (tracked && !tracked.isConnected) {
      tracked = null;
      resetTextInputState(doc);
    }
  });
  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('focusout', onFocusOut, true);
  mo.observe(doc.body, { childList: true, subtree: true });
  return () => {
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('focusout', onFocusOut, true);
    mo.disconnect();
  };
}

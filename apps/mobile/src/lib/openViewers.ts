// The full-screen viewers open over the current screen (components/ui/Viewer.tsx). Each is its own
// native window above the navigator, so going to another screen closes them from here.

const open = new Set<() => void>();

/** Returns the call that marks it closed. */
export function registerViewer(close: () => void): () => void {
  open.add(close);
  return () => {
    open.delete(close);
  };
}

export function closeViewers(): void {
  for (const close of [...open]) close();
}

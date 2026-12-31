import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { chatPreviews, type Preview } from './previews.js';
import { useChatStore } from './store.js';

/** Previews open full screen as one set, and the one that shows. */
export interface Gallery {
  previews: readonly Preview[];
  index: number;
  /** Move by `delta`; past either end it stays. */
  step(delta: -1 | 1): void;
  close(): void;
}

/** One preview with nothing either side of it. */
export const galleryOf = (preview: Preview, close: () => void): Gallery => ({
  previews: [preview],
  index: 0,
  step: () => undefined,
  close,
});

/** The set a screen has open. It holds still while it is open: what arrives meanwhile is in the next one. */
export function useGallery(): {
  gallery: Gallery | null;
  show(previews: readonly Preview[], url: string): void;
  close(): void;
} {
  const [open, setOpen] = useState<Pick<Gallery, 'previews' | 'index'> | null>(null);
  const show = useCallback((previews: readonly Preview[], url: string): void => {
    const index = previews.findIndex((p) => p.url === url);
    if (index === -1) throw new Error(`${url} is not one of the previews it was opened from`);
    setOpen({ previews, index });
  }, []);
  const step = useCallback(
    (delta: -1 | 1): void =>
      setOpen((o) => (o && o.previews[o.index + delta] ? { ...o, index: o.index + delta } : o)),
    [],
  );
  const close = useCallback((): void => setOpen(null), []);
  const gallery = useMemo(() => open && { ...open, step, close }, [open, step, close]);
  return { gallery, show, close };
}

const OpenPreviewContext = createContext<(url: string) => void>(() => {
  throw new Error('A preview was opened outside a chat');
});
export const OpenPreviewProvider = OpenPreviewContext.Provider;

/** Opens the preview at an address, among all of its chat's. */
export const useOpenPreview = (): ((url: string) => void) => useContext(OpenPreviewContext);

/** The gallery of one chat's pictures and files, and what its transcript opens it with. */
export function useChatGallery(chatId: string): {
  gallery: Gallery | null;
  open(url: string): void;
} {
  const { gallery, show, close } = useGallery();
  const open = useCallback(
    (url: string): void =>
      show(chatPreviews(chatId, useChatStore.getState().timelines[chatId] ?? []), url),
    [chatId, show],
  );
  useEffect(() => close, [chatId, close]);
  return { gallery, open };
}

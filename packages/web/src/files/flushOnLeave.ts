import { useFilesStore } from '@patch/client';

/** Save every file with unsaved text when the page is hidden or going away; returns the way to stop. */
export function flushFilesOnLeave(): () => void {
  const flush = (): void => void useFilesStore.getState().flushAll();
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

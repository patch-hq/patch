import { sizedUrl } from '@patch/client';

/** `url` as a display-size copy. `shownAt` is the widest it is drawn, in CSS px. The lightbox keeps the original. */
export const thumbUrl = (url: string, shownAt = 800): string =>
  sizedUrl(url, Math.min(window.innerWidth, shownAt), window.devicePixelRatio || 1);

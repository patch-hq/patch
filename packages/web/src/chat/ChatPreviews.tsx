import type { JSX, ReactNode } from 'react';
import { OpenPreviewProvider, useChatGallery } from '@patch/client';
import { PreviewViewer } from '../components/preview/PreviewViewer.js';

/** What in a chat opens its pictures and files, and the viewer they open in. */
export function ChatPreviews({
  chatId,
  children,
}: {
  chatId: string;
  children: ReactNode;
}): JSX.Element {
  const { gallery, open } = useChatGallery(chatId);
  return (
    <OpenPreviewProvider value={open}>
      {children}
      {gallery ? <PreviewViewer gallery={gallery} /> : null}
    </OpenPreviewProvider>
  );
}

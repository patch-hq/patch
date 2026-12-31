import React from 'react';
import { OpenPreviewProvider, useChatGallery } from '@patch/client';
import { PreviewViewer } from '../preview/PreviewViewer';

/** What in a chat opens its pictures and files, and the viewer they open in. */
export function ChatPreviews({
  chatId,
  children,
}: {
  chatId: string;
  children: React.ReactNode;
}): React.ReactElement {
  const { gallery, open } = useChatGallery(chatId);
  return (
    <OpenPreviewProvider value={open}>
      {children}
      {gallery ? <PreviewViewer gallery={gallery} chatId={chatId} /> : null}
    </OpenPreviewProvider>
  );
}

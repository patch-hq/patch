import { toolLabel, type AttachmentRef } from '@patch/wire';
import type { ReadFile } from '@patch/wire/rows';
import {
  linkFilePayload,
  viewFilePayload,
  type LinkFileView,
  type ViewFileView,
} from './fileCards.js';
import type { ChatEventEntry, LocalAttachment } from './types.js';

/** A picture or file the full-screen viewer can show. */
export interface Preview {
  /** `page` is the agent's own HTML and may run script; `document` is a page the host drew of a file, and may not. */
  kind: 'image' | 'pdf' | 'page' | 'document';
  /** The address of what is shown. It names the preview: the same address is the same thing. */
  url: string;
  name: string;
  /** The address of the file itself, to download; null when there is only what is shown. */
  file: string | null;
}

export const imagePreview = (url: string, name: string): Preview => ({
  kind: 'image',
  url,
  name,
  file: url,
});

export function viewFilePreview(view: ViewFileView): Preview | null {
  const { kind, url, name, previewUrl } = view;
  switch (kind) {
    case 'image':
      return imagePreview(url, name);
    case 'pdf':
      return { kind, url, name, file: url };
    case 'html':
      return { kind: 'page', url, name, file: null };
    case 'file':
      return previewUrl === undefined
        ? null
        : { kind: 'document', url: previewUrl, name, file: url };
    case 'audio':
    case 'video':
      return null;
  }
}

export function linkFilePreview({ name, previewUrl }: LinkFileView): Preview | null {
  return previewUrl === undefined ? null : { kind: 'document', url: previewUrl, name, file: null };
}

/** The pictures among files not sent yet. */
export const attachmentPreviews = (
  files: readonly { kind: string; name: string; previewUrl?: string; url?: string }[],
): Preview[] =>
  files.flatMap((file) => {
    const address = file.previewUrl ?? file.url;
    return file.kind === 'image' && address !== undefined ? [imagePreview(address, file.name)] : [];
  });

/** The pictures among the files a tool box read. */
export const readPreviews = (files: readonly ReadFile[]): Preview[] =>
  files.flatMap(({ name, preview }) =>
    preview.kind === 'image' ? [imagePreview(preview.image.src, name)] : [],
  );

/** A sent file, matched by its place in the turn to what the server stored of it, once it has. */
export interface SentAttachment {
  name: string;
  kind: 'image' | 'file';
  /** Where the server serves it; absent until it has landed. */
  served?: string;
  preview: Preview | null;
}

/** The files a turn carries. One sent from this device is shown from its local copy. */
export function sentAttachments(
  chatId: string,
  { attachments, localAttachments }: Pick<ChatEventEntry, 'attachments' | 'localAttachments'>,
): SentAttachment[] {
  const files: readonly (AttachmentRef | LocalAttachment)[] = localAttachments?.length
    ? localAttachments
    : (attachments ?? []);
  return files.map((file, i) => {
    const ref = 'id' in file ? file : attachments?.[i];
    const served =
      ref && `/api/chats/${encodeURIComponent(chatId)}/attachment/${encodeURIComponent(ref.id)}`;
    const image = 'uri' in file ? file.uri : served;
    return {
      name: file.name,
      kind: file.kind,
      ...(served === undefined ? {} : { served }),
      preview:
        file.kind === 'image' && image !== undefined
          ? imagePreview(image, file.name)
          : file.mimeType === 'application/pdf' && served !== undefined
            ? { kind: 'pdf', url: served, name: file.name, file: served }
            : null,
    };
  });
}

/** Every picture and file preview in a chat, in the order the transcript shows them, each once. */
export function chatPreviews(chatId: string, timeline: readonly ChatEventEntry[]): Preview[] {
  const tools = new Map<string, string>();
  const found = new Map<string, Preview>();
  const add = (preview: Preview | null): void => {
    if (preview && !found.has(preview.url)) found.set(preview.url, preview);
  };
  for (const entry of timeline) {
    for (const sent of sentAttachments(chatId, entry)) add(sent.preview);
    if (entry.callId === undefined) continue;
    if (entry.kind === 'tool_call' && entry.tool) tools.set(entry.callId, toolLabel(entry.tool));
    if (entry.kind !== 'tool_result') continue;
    const tool = tools.get(entry.callId);
    if (tool === 'view_file') {
      const view = viewFilePayload(entry.toolResult);
      add(view && viewFilePreview(view));
    } else if (tool === 'link_file') {
      const link = linkFilePayload(entry.toolResult);
      add(link && linkFilePreview(link));
    }
  }
  return [...found.values()];
}

import { z } from 'zod';
import { route } from './route.js';

/** `path` is relative to the calling chat's own folder, and `chatId` is baked in by the MCP child, so a doc tool always acts on the calling chat. */
const DocPath = z.object({ chatId: z.string().min(1), path: z.string().min(1) });
const DocSuggestBody = DocPath.extend({ find: z.string().min(1), replace: z.string() }).strict();
const DocCommentBody = DocPath.extend({ anchor: z.string(), text: z.string().min(1) }).strict();
const DocReplyBody = DocPath.extend({
  threadId: z.string().min(1),
  text: z.string().min(1),
}).strict();
const DocConvertBody = DocPath.strict();
const DocExportBody = DocPath.extend({ format: z.enum(['docx', 'pdf', 'md']) }).strict();

export const docSuggest = route({
  method: 'POST',
  path: '/internal/doc/suggest',
  body: DocSuggestBody,
  result: z.unknown(),
});

export const docComment = route({
  method: 'POST',
  path: '/internal/doc/comment',
  body: DocCommentBody,
  result: z.unknown(),
});

export const docReply = route({
  method: 'POST',
  path: '/internal/doc/reply',
  body: DocReplyBody,
  result: z.unknown(),
});

export const docConvert = route({
  method: 'POST',
  path: '/internal/doc/convert',
  body: DocConvertBody,
  result: z.object({ mdPath: z.string(), warnings: z.array(z.string()), reused: z.boolean() }),
});

/** The agent tool gets the path and warnings only: shipping the bytes through the socket to discard them is waste. */
export const docExport = route({
  method: 'POST',
  path: '/internal/doc/export',
  body: DocExportBody,
  result: z.object({ path: z.string(), warnings: z.array(z.string()) }),
});

/** The body is the calling chat and the edit, checked by the handler against the wire's edit schema. */
export const meetingNotes = route({
  method: 'POST',
  path: '/internal/meeting-notes',
  result: z.object({ ok: z.boolean(), changed: z.string() }),
});

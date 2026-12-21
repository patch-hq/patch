import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { ToolCtx } from './ctx.js';

export function registerDocs(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_doc_suggest',
    {
      _meta: {
        blurb: 'Proposes a tracked edit to a Markdown document for the user to accept or reject.',
      },
      description:
        "Propose a tracked edit to a Markdown document open in Propose mode — rendered to the user as an accept/reject suggestion, never applied directly. Refused outright if the document is not in Propose mode (use Edit/Write in Change mode; use patch_doc_comment in Comment mode — no text tool reaches the document there). `find` must be an EXACT, CURRENTLY UNIQUE substring of the document, same contract Edit's old_string holds. `replace` is what it becomes if accepted — empty string for a pure deletion.",
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        find: z.string().min(1),
        replace: z.string(),
      },
    },
    async (args) => run(contract.docSuggest, { body: { chatId: caller.chatId, ...args } }),
  );

  server.registerTool(
    'patch_doc_comment',
    {
      _meta: { blurb: 'Leaves a new comment thread on a passage of a Markdown document.' },
      description:
        "Leave a NEW comment thread on a Markdown document, anchored to a passage — available in every mode (it never touches the document's text). Use when you have something to say about a passage that doesn't call for patch_doc_suggest/Edit — a question, a flag, a note. `anchor` should be a short exact quote from the document.",
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        anchor: z.string().describe('A short exact quote from the document this comment is about.'),
        text: z.string().min(1),
      },
    },
    async (args) => run(contract.docComment, { body: { chatId: caller.chatId, ...args } }),
  );

  server.registerTool(
    'patch_doc_reply',
    {
      _meta: { blurb: 'Replies inside an existing comment thread on a Markdown document.' },
      description:
        'Reply inside an EXISTING comment thread on a Markdown document — how you answer a comment the user left, which arrives as a "New comment" note naming the threadId. Available in every mode.',
      inputSchema: {
        path: z.string().min(1).describe("The document's path, relative to this chat's folder."),
        threadId: z.string().min(1),
        text: z.string().min(1),
      },
    },
    async (args) => run(contract.docReply, { body: { chatId: caller.chatId, ...args } }),
  );

  server.registerTool(
    'patch_doc_convert',
    {
      _meta: { blurb: 'Converts a .docx in the chat folder to a Markdown document beside it.' },
      description:
        "Convert a .docx in this chat's folder to the Markdown document editor — the same conversion opening the file in a surface triggers. The original .docx is left untouched; the converted .md lands beside it (same basename). Re-running this on a .docx that hasn't changed since the last conversion is a no-op (reused:true) rather than overwriting any edits made to the .md since. Returns `{mdPath, warnings, reused}` — `warnings` names anything that couldn't convert (tracked changes, embedded objects, multi-column layout), never silently dropped.",
      inputSchema: {
        path: z.string().min(1).describe("The .docx file's path, relative to this chat's folder."),
      },
    },
    async (args) => run(contract.docConvert, { body: { chatId: caller.chatId, ...args } }),
  );

  server.registerTool(
    'patch_doc_export',
    {
      _meta: { blurb: 'Exports a Markdown document to .docx, .pdf or .md beside it.' },
      description:
        "Export a Markdown document this chat's folder holds to .docx, .pdf or .md — the agent-side equivalent of the editor's Download/Save as menu. Writes the exported file beside the .md (same basename, new extension) and returns `{path, warnings}` — `warnings` names anything the export couldn't carry over (e.g. an image it couldn't embed), never silently dropped. The file's bytes are NOT returned here (base64 would waste context on binary); read the result with a file tool if you need to inspect it, or just tell the user it's there.",
      inputSchema: {
        path: z.string().min(1).describe("The .md file's path, relative to this chat's folder."),
        format: z
          .enum(['docx', 'pdf', 'md'])
          .describe('Output format; the file is written beside the .md with this extension.'),
      },
    },
    async (args) => run(contract.docExport, { body: { chatId: caller.chatId, ...args } }),
  );
}

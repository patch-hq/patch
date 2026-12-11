import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MeetingAgentNotesEdit } from '@patch/wire';
import { parse, refuse } from './errors.js';
import { registerArtifacts, type ArtifactsDeps } from './artifacts.js';
import type { RouteKit } from './kit.js';

export interface DocsDeps extends ArtifactsDeps {
  /** The chat agent changing its meeting's notes; returns the chip label. */
  meetingAgentEdit: (chatId: string, edit: MeetingAgentNotesEdit) => string;
}

type DocOutcome<V> = { ok: true; value: V } | { ok: false; code: string; message: string };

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

const docErrorStatus = (code: string): number =>
  code === 'chat_not_found' || code === 'not_found'
    ? 404
    : code === 'path_escape' || code === 'conflict'
      ? 409
      : code === 'invalid'
        ? 400
        : code === 'browser_missing'
          ? 503
          : 500;

export function registerDocs(app: FastifyInstance, kit: RouteKit, deps: DocsDeps): void {
  const { daemon } = deps;
  const { logged } = kit;
  // Each host method answers `{ok, value}` or `{ok:false, code, message}` rather than throwing.
  const docRoute = <S extends z.ZodType<{ chatId: string }>, V>(
    name: string,
    schema: S,
    run: (input: z.infer<S>) => DocOutcome<V> | Promise<DocOutcome<V>>,
    present: (value: V) => unknown = (value) => value,
  ): void => {
    app.post(`/internal/doc/${name}`, async (req) => {
      const input = parse(schema, req.body);
      const { chatId } = input;
      return logged(
        { tool: `patch_doc_${name}`, callerChatId: chatId, targetChatId: chatId },
        async () => {
          const result = await run(input);
          if (!result.ok) throw refuse(docErrorStatus(result.code), result.code, result.message);
          return present(result.value);
        },
      );
    });
  };
  docRoute('suggest', DocSuggestBody, (i) =>
    daemon.docs.suggest(i.chatId, i.path, i.find, i.replace),
  );
  docRoute('comment', DocCommentBody, (i) =>
    daemon.docs.agentComment(i.chatId, i.path, i.anchor, i.text),
  );
  docRoute('reply', DocReplyBody, (i) =>
    daemon.docs.agentReply(i.chatId, i.path, i.threadId, i.text),
  );
  docRoute('convert', DocConvertBody, (i) => daemon.docs.convertDocx(i.chatId, i.path));
  // The agent tool gets the path and warnings only: shipping the bytes through the socket to discard them is waste.
  docRoute(
    'export',
    DocExportBody,
    (i) => daemon.docs.exportDoc(i.chatId, i.path, i.format),
    (value) => ({ path: value.path, warnings: value.warnings }),
  );

  // A refusal (no meeting, unknown point, a figure with no source) goes back to the agent as the error.
  app.post('/internal/meeting-notes', async (req) => {
    const body = req.body as { callerChatId?: unknown; edit?: unknown };
    const parsed = MeetingAgentNotesEdit.safeParse(body?.edit);
    if (typeof body?.callerChatId !== 'string' || !parsed.success) {
      throw refuse(
        400,
        'invalid_input',
        parsed.success ? 'callerChatId is required' : parsed.error.message,
      );
    }
    const { callerChatId } = body;
    return logged({ tool: 'patch_meeting_notes', callerChatId }, () => {
      try {
        return { ok: true, changed: deps.meetingAgentEdit(callerChatId, parsed.data) };
      } catch (err) {
        throw refuse(409, 'meeting_edit_failed', err);
      }
    });
  });

  registerArtifacts(app, kit, deps);
}

import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { MeetingAgentNotesEdit } from '@patch/wire';
import {
  docComment,
  docConvert,
  docExport,
  docReply,
  docSuggest,
  meetingNotes,
  type RouteDef,
  type RouteParts,
  type RouteResult,
} from '@patch/wire/control';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface DocsDeps {
  daemon: Daemon;
  /** The chat agent changing its meeting's notes; returns the chip label. */
  meetingAgentEdit: (chatId: string, edit: MeetingAgentNotesEdit) => string;
}

type DocOutcome<V> = { ok: true; value: V } | { ok: false; code: string; message: string };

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
  // Each host method answers `{ok, value}` or `{ok:false, code, message}` rather than throwing.
  function docRoute<D extends RouteDef & { body: object }>(
    entry: D,
    run: (
      input: RouteParts<D>['body'],
    ) => DocOutcome<RouteResult<D>> | Promise<DocOutcome<RouteResult<D>>>,
  ): void;
  function docRoute<D extends RouteDef & { body: object }, V>(
    entry: D,
    run: (input: RouteParts<D>['body']) => DocOutcome<V> | Promise<DocOutcome<V>>,
    present: (value: V) => RouteResult<D>,
  ): void;
  function docRoute(
    entry: RouteDef,
    run: (input: never) => DocOutcome<unknown> | Promise<DocOutcome<unknown>>,
    present: (value: never) => unknown = (value) => value,
  ): void {
    kit.route(app, entry, async ({ body }) => {
      const result = await run(body as never);
      if (!result.ok) throw refuse(docErrorStatus(result.code), result.code, result.message);
      return present(result.value as never);
    });
  }
  docRoute(docSuggest, (i) => daemon.docs.suggest(i.chatId, i.path, i.find, i.replace));
  docRoute(docComment, (i) => daemon.docs.agentComment(i.chatId, i.path, i.anchor, i.text));
  docRoute(docReply, (i) => daemon.docs.agentReply(i.chatId, i.path, i.threadId, i.text));
  docRoute(docConvert, (i) => daemon.docs.convertDocx(i.chatId, i.path));
  docRoute(
    docExport,
    (i) => daemon.docs.exportDoc(i.chatId, i.path, i.format),
    (value) => ({ path: value.path, warnings: value.warnings }),
  );

  // A refusal (no meeting, unknown point, a figure with no source) goes back to the agent as the error.
  kit.route(app, meetingNotes, async ({ req }) => {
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
    try {
      return { ok: true, changed: deps.meetingAgentEdit(callerChatId, parsed.data) };
    } catch (err) {
      throw refuse(409, 'meeting_edit_failed', err);
    }
  });
}

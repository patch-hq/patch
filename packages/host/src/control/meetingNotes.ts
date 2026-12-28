import type { FastifyInstance } from 'fastify';
import { MeetingAgentNotesEdit } from '@patch/wire';
import { meetingNotes } from '@patch/wire/control';
import { callerChat } from './caller.js';
import { refuse } from './errors.js';
import { open, type RouteKit } from './kit.js';

export interface MeetingNotesDeps {
  /** The chat agent changing its meeting's notes; returns the chip label. */
  meetingAgentEdit: (chatId: string, edit: MeetingAgentNotesEdit) => string;
}

export function registerMeetingNotes(
  app: FastifyInstance,
  kit: RouteKit,
  deps: MeetingNotesDeps,
): void {
  // A refusal (no meeting, unknown point, a figure with no source) goes back to the agent as the error.
  kit.route(
    app,
    meetingNotes,
    open(async ({ req }) => {
      const callerChatId = callerChat(req);
      const parsed = MeetingAgentNotesEdit.safeParse((req.body as { edit?: unknown } | null)?.edit);
      if (!parsed.success) throw refuse(400, 'invalid_input', parsed.error.message);
      try {
        return { ok: true, changed: deps.meetingAgentEdit(callerChatId, parsed.data) };
      } catch (err) {
        throw refuse(409, 'meeting_edit_failed', err);
      }
    }),
  );
}

import type { FastifyInstance } from 'fastify';
import { MeetingAgentNotesEdit } from '@patch/wire';
import { meetingNotes } from '@patch/wire/control';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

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

// Which surfaces may put each frame on the account socket: the socket's half of
// `routes.ts`. The value is the scopes that admit the frame (a surface needs any
// one). A frame a surface may send that is not here stops the server from
// starting, so a new one is closed to everyone until its line is written.
//
// This table comes before a frame's own rules and replaces none of them: a
// sensitive card's answer is still judged in `permissions/answers.ts`.

import { EVENT_DIRECTIONS, sentBy, type WireEventType } from '@patch/wire';
import type { Scope } from './caller.js';

export const FRAMES = {
  // The connection and what the surface is showing
  hello: ['account', 'screen', 'voice'],
  'auth.proof': ['account', 'screen', 'voice'],
  ack: ['account'],
  // Carries another frame, which is judged by its own line.
  change: ['account', 'screen', 'voice'],
  'surface.heartbeat': ['account', 'screen', 'voice'],
  'surface.foregrounded': ['account', 'screen', 'voice'],
  'surface.backgrounded': ['account', 'screen', 'voice'],
  'surface.input': ['account', 'screen', 'voice'],
  'surface.speech_engines': ['account', 'screen', 'voice'],
  'feed.resume': ['account', 'screen', 'voice'],
  'feed.follow': ['account', 'screen', 'voice'],
  'view_position.set': ['account'],
  'list_view.set': ['account'],

  // Chats
  'chat.focus_change': ['account', 'screen', 'voice'],
  'chat.history_request': ['account', 'screen'],
  // A screen's only where the owner trusts whoever speaks to it (`speaksForOwner`).
  'chat.input': ['account', 'screen'],
  // A voice-only app's is cut to the chat of a call it holds, a plain card or a question, and no level (`permissions/voice-answers.ts`).
  'chat.permission_response': ['account', 'voice'],
  'chat.question_activity': ['account', 'voice'],
  'chat.spawn_request': ['account'],
  'chat.fork_request': ['account'],
  'chat.side_request': ['account'],
  'chat.stop_request': ['account'],
  'chat.continue_request': ['account'],
  'chat.resume_request': ['account'],
  'chat.resume_now_request': ['account'],
  'chat.running_stop': ['account'],
  'chat.tool_cancel_request': ['account'],
  'chat.unqueue_request': ['account'],
  'chat.promote_request': ['account'],
  'chat.edit_queued_request': ['account'],
  'chat.send_back_request': ['account'],
  'chat.branch_switch_request': ['account'],
  'chat.branch_rename_request': ['account'],
  'chat.handoff_recover_request': ['account'],
  'chat.settings': ['account'],
  'chat.model_request': ['account'],
  'chat.effort_request': ['account'],
  'chat.account_request': ['account'],
  'chat.pin_request': ['account'],
  'chat.archive_request': ['account'],
  'chat.hide_request': ['account'],
  'chat.snooze_request': ['account'],
  'chat.snooze_back_clear_request': ['account'],
  'composer_draft.set': ['account'],
  'composer_draft.clear': ['account'],
  'new_chat_draft.set': ['account'],
  'new_chat_draft.remove': ['account'],
  'tasks.op': ['account'],
  'tasks.place': ['account'],
  'patch.peek.request': ['account'],
  'patch.send_to': ['account'],
  'patch.spawn': ['account'],

  // Calls and meetings
  'call.command': ['person', 'screen', 'voice'],
  'meeting.audio': ['account'],
  'meeting.audio_retry_request': ['account'],
  'meeting.control_request': ['account'],
  'meeting.get_request': ['account'],
  'meeting.action_request': ['account'],
  'meeting.notes_request': ['account'],
  'meeting.my_notes_request': ['account'],
  'meeting.research_request': ['account'],
  'meeting.writeup_request': ['account'],

  // Hosts, their folders and files
  'host.rename': ['account'],
  'host.settings': ['account'],
  'host.update': ['account'],
  'host.component_install': ['account'],
  'host.component_remove': ['account'],
  'host.backend_install': ['account'],
  'host.backend_add_account': ['account'],
  'host.backend_usage_refresh': ['account'],
  'host.voice_catalog_refresh': ['account'],
  'host.folder_add': ['account'],
  'host.folder_remove': ['account'],
  'host.trusted_folder_add': ['person'],
  'host.trusted_folder_remove': ['person'],
  'host.claude_mcp_save': ['person'],
  'host.claude_mcp_remove': ['person'],
  'patch.host_files.open': ['account'],
  'patch.host_search.request': ['account'],
  'patch.host_search.cancel': ['account'],
  'patch.host_search.close': ['account'],

  // Hands on a host: its shell, its browser and its screen
  'patch.terminal.open': ['person'],
  'patch.terminal.input': ['person'],
  'patch.terminal.signal': ['person'],
  'patch.terminal.resize': ['person'],
  'patch.terminal.close': ['person'],
  'patch.browser_view.watch': ['person'],
  'patch.browser_view.stop': ['person'],
  'patch.browser_view.open': ['person'],
  'patch.browser_view.input': ['person'],
  'patch.browser_view.drive': ['person'],
  'patch.browser_handoff.input': ['person'],
  'patch.browser_handoff.control': ['person'],
  'patch.screen_control.drive': ['person'],
} as const satisfies Partial<Record<WireEventType, readonly Scope[]>>;

export type SurfaceFrameType = keyof typeof FRAMES;

/** Whether this is a frame surfaces send at all, whichever may. */
export const isSurfaceFrame = (type: WireEventType): type is SurfaceFrameType => type in FRAMES;

for (const type of Object.keys(EVENT_DIRECTIONS) as WireEventType[]) {
  if (sentBy('surface', type) !== isSurfaceFrame(type)) {
    throw new Error(`${type}: caller/frames.ts and what a surface may send do not agree`);
  }
}

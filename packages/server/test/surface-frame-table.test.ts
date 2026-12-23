import { describe, expect, it } from 'vitest';
import { surfaceFrameTable, type SurfaceFramesDeps } from '../src/ws/surface-frames/index.js';

/** Every frame type a surface could send before the dispatch became a table. */
const ACCEPTED_SURFACE_FRAMES = [
  'surface.heartbeat',
  'surface.input',
  'surface.speech_engines',
  'surface.foregrounded',
  'surface.backgrounded',
  'call.command',
  'chat.focus_change',
  'chat.input',
  'chat.spawn_request',
  'composer_draft.set',
  'composer_draft.clear',
  'view_position.set',
  'list_view.set',
  'new_chat_draft.set',
  'new_chat_draft.remove',
  'tasks.op',
  'tasks.place',
  'host.rename',
  'host.settings',
  'host.component_install',
  'host.backend_install',
  'host.component_remove',
  'host.update',
  'host.folder_add',
  'host.folder_remove',
  'host.claude_mcp_save',
  'host.claude_mcp_remove',
  'host.backend_add_account',
  'host.backend_usage_refresh',
  'host.voice_catalog_refresh',
  'chat.fork_request',
  'chat.side_request',
  'chat.permission_response',
  'chat.continue_request',
  'chat.stop_request',
  'chat.tool_cancel_request',
  'chat.resume_now_request',
  'chat.branch_switch_request',
  'chat.branch_rename_request',
  'chat.send_back_request',
  'chat.resume_request',
  'chat.pin_request',
  'chat.question_activity',
  'meeting.control_request',
  'meeting.get_request',
  'meeting.audio',
  'patch.browser_view.watch',
  'patch.browser_view.stop',
  'patch.browser_handoff.input',
  'patch.browser_handoff.control',
  'patch.browser_view.input',
  'patch.browser_view.drive',
  'patch.browser_view.open',
  'meeting.action_request',
  'meeting.notes_request',
  'meeting.my_notes_request',
  'meeting.writeup_request',
  'meeting.research_request',
  'chat.archive_request',
  'chat.snooze_request',
  'chat.snooze_back_clear_request',
  'chat.hide_request',
  'chat.settings',
  'chat.model_request',
  'chat.running_stop',
  'chat.handoff_recover_request',
  'chat.account_request',
  'patch.peek.request',
  'patch.send_to',
  'patch.spawn',
  'ack',
  'patch.terminal.open',
  'patch.host_search.request',
  'patch.host_search.cancel',
  'patch.host_search.close',
  'patch.terminal.input',
  'patch.terminal.signal',
  'patch.terminal.resize',
  'patch.terminal.close',
  'chat.history_request',
  'feed.resume',
  'feed.follow',
  'hello',
];

/** Answered by the server's queue, so accepted only when one is configured. */
const QUEUE_FRAMES = ['chat.unqueue_request', 'chat.edit_queued_request', 'chat.promote_request'];

describe('surface frame table', () => {
  it('has an entry for every frame type the server accepted from a surface', () => {
    const table = surfaceFrameTable({ serverQueue: {} } as unknown as SurfaceFramesDeps);
    const missing = [...ACCEPTED_SURFACE_FRAMES, ...QUEUE_FRAMES].filter(
      (type) => !(type in table),
    );
    expect(missing).toEqual([]);
  });

  it('refuses the queue controls when no server queue is configured', () => {
    const table = surfaceFrameTable({} as unknown as SurfaceFramesDeps);
    expect(QUEUE_FRAMES.filter((type) => type in table)).toEqual([]);
  });

  it('has no entry for a type that is not valid surface→server', () => {
    const table = surfaceFrameTable({ serverQueue: {} } as unknown as SurfaceFramesDeps);
    const allowed = new Set([...ACCEPTED_SURFACE_FRAMES, ...QUEUE_FRAMES]);
    expect(Object.keys(table).filter((type) => !allowed.has(type))).toEqual([]);
  });

  it('takes no folder trust from a socket: that is the account-only REST route', () => {
    const table = surfaceFrameTable({ serverQueue: {} } as unknown as SurfaceFramesDeps);
    expect(Object.keys(table)).not.toContain('chat.trust_folder_request');
  });
});

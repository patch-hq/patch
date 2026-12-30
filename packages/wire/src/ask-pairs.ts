// The frame a peer answers each request with, matched by `requestId`: what the server asks hosts, what it asks
// devices on the device control socket, then what a host asks the server. An answer may be a run of frames of one type (`diag_result`): the
// asker streams them and the one it marks final is the answer.

import type { DeviceControlInbound, DeviceControlOutbound } from './device-control.js';
import type { WireEvent } from './events.js';

// Hosts

export const ANSWER_TO = {
  'patch.background_task_stats.request': 'patch.background_task_stats.response',
  'patch.delegate_control.request': 'patch.delegate_control.response',
  'patch.watch_output.request': 'patch.watch_output.response',
  'patch.watch_checkin.request': 'patch.watch_checkin.response',
  'patch.goal_draft.request': 'patch.goal_draft.response',
  'patch.skills.request': 'patch.skills.response',
  'patch.backends.request': 'patch.backends.response',
  'patch.models.request': 'patch.models.response',
  'patch.voice_note.transcribe_request': 'patch.voice_note.transcribe_response',
  'patch.voice.turn_check_request': 'patch.voice.turn_check_response',
  'patch.voice.direct_transcribe_request': 'patch.voice.direct_transcribe_response',
  'patch.voice.direct_speak_request': 'patch.voice.direct_speak_response',
  'patch.voice.direct_flux_open': 'patch.voice.direct_flux_closed',
  'patch.attachment.store_request': 'patch.attachment.store_response',
  'patch.blob.request': 'patch.blob.response',
  'patch.folders.browse.request': 'patch.folders.browse.response',
  'patch.host_files.request': 'patch.host_files.response',
  'patch.mcp_app.request': 'patch.mcp_app.response',
  'patch.session_history.request': 'patch.session_history.response',
  'patch.tts.request': 'patch.tts.response',
  'patch.voiceprint.request': 'patch.voiceprint.response',
  'patch.recurrence.translate.request': 'patch.recurrence.translate.response',
  'patch.aws_profile_check.request': 'patch.aws_profile_check.response',
  'hook.check_request': 'hook.check_result',
  'patch.browser_use.request': 'patch.browser_use.response',
  'patch.screen_control.request': 'patch.browser_use.response',
  'call.take': 'call.take.response',
} as const;

export type AskRequestType = keyof typeof ANSWER_TO;

/** A request that has an answer in the table. */
export type AskRequest = Extract<WireEvent, { type: AskRequestType }>;

/** The frame that answers request `Q`. */
export type AnswerTo<Q extends { type: AskRequestType }> = Extract<
  WireEvent,
  { type: (typeof ANSWER_TO)[Q['type']] }
>;

// Devices

export const DEVICE_ANSWER_TO = {
  tv_command: 'tv_result',
  diag: 'diag_result',
} as const;

/** Every frame the server and a device exchange on the control socket. */
export type DeviceFrame = DeviceControlOutbound | DeviceControlInbound;

// Host to server

export const SERVER_ANSWER_TO = {
  'credential.request': 'credential.response',
  'patch.jobs.request': 'patch.jobs.response',
  'patch.jobs.run.request': 'patch.jobs.response',
  'patch.webhooks.request': 'patch.webhooks.response',
  'patch.artifact.publish_request': 'patch.artifact.publish_response',
  'patch.api.request': 'patch.api.response',
  'patch.accounts.request': 'patch.accounts.response',
  'patch.pad.request': 'patch.pad.response',
  'patch.list_chats.request': 'patch.list_chats.response',
  'patch.search_chats.request': 'patch.search_chats.response',
  'patch.activity.request': 'patch.activity.response',
  'patch.host_log.request': 'patch.host_log.response',
  'timers.request': 'timers.response',
  'screens.request': 'screens.response',
  'patch.spawn': 'patch.spawn.response',
  'patch.peek.request': 'patch.peek.response',
  'patch.history.request': 'patch.history.response',
  'patch.send_to': 'patch.send_to.response',
  'patch.reply.request': 'patch.reply.response',
  'patch.stop': 'patch.stop.response',
  'patch.snooze': 'patch.snooze.response',
  'patch.call_switch': 'patch.call_switch.response',
  'patch.call_action': 'patch.call_action.response',
  'web_bot_auth.sign_request': 'web_bot_auth.sign_response',
} as const;

export type ServerRequestType = keyof typeof SERVER_ANSWER_TO;

/** A request a host puts to the server that has an answer in the table. */
export type ServerRequest = Extract<WireEvent, { type: ServerRequestType }>;

/** The frame that answers the host's request `Q`. */
export type ServerAnswerTo<Q extends { type: ServerRequestType }> = Extract<
  WireEvent,
  { type: (typeof SERVER_ANSWER_TO)[Q['type']] }
>;

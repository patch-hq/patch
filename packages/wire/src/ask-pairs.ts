// The frame a peer answers each of the server's requests with, matched by `requestId`: hosts first, then
// devices on the device control socket. An answer may be a run of frames of one type (`diag_result`): the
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

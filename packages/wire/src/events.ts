// All wire-protocol event schemas.
//
// Source of truth: spec/03-wire-protocol.md. Auth events extend per spec/10-auth.md.
// Every event is a zod object with a literal `type` discriminator. The full
// `WireEvent` type is the discriminated union exported from `./index.ts`.
//
// Per spec: every chat-scoped event carries `seq` (per-chat monotonic). Surface
// inputs (`chat.input`) carry `localId` for server-side dedup on (chatId, localId).

import { AccountRefusal, AccountState } from './accountState.js';
import { CHECK_OUTCOMES, CheckKind, CheckProof } from './check.js';
import { ScreenMode, ScreenSessionView, ScreenUseStatus } from './screen-control.js';
import {
  CallAckEvent,
  CallCommandEvent,
  CallRecordEvent,
  CallSetEvent,
  CallSurfaceGoneEvent,
  CallTakeEvent,
  CallTakeResponseEvent,
  CallReleaseEvent,
  CallRefusedEvent,
  PatchCallSwitchEvent,
  PatchCallSwitchResponseEvent,
  PatchCallActionEvent,
  PatchCallActionResponseEvent,
} from './call-model.js';
import { z } from 'zod';
import {
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
  FLUX_EOT_THRESHOLD_MAX,
  FLUX_EOT_THRESHOLD_MIN,
  FLUX_EOT_TIMEOUT_MS_MAX,
  FLUX_EOT_TIMEOUT_MS_MIN,
} from './flux.js';
import { openEnum } from './openEnum.js';
import { isVoiceAppAddress } from './voice-app-allowed.js';
import {
  CALL_SOUND_VOLUME_DEFAULT,
  CALL_SOUND_VOLUME_MAX,
  CALL_SOUND_VOLUME_MIN,
} from './call-sound-volume.js';
import { DecisionAction, DecisionAnswer, DecisionView } from './decisions.js';
import {
  HostMemorySyncEvent,
  HostMemoryUpEvent,
  MemoriesChangedEvent,
  MemoryChangesEvent,
} from './memories.js';
import {
  ServerEndpointEvent,
  ServerMoveProgressEvent,
  ServerMoveRecord,
  ServerMoveStartEvent,
} from './server-move.js';
import { CompatVerdict } from './compat-verdict.js';
import { HostUpdateStatus, SandboxState, UserEnvState } from './host-update-status.js';
import { PermissionMode } from './permission-mode.js';
import { AccessCard } from './access/card.js';
import { AgentAccess, DEFAULT_AGENT_ACCESS, Level, LevelOffer } from './access/group.js';
import { SensitiveCard } from './sensitive/card.js';
import { askingFields, listAskingFields } from './access/check.js';
import { sensitiveAnswerField } from './access/legacy.js';
import { OutsideContentMode, SensitiveActionsMode } from './sensitive/setting.js';
import { Panel, SystemLine } from './line.js';
import { isValidTimeZone } from './cron-tz.js';
import {
  CatalogProvider,
  DEFAULT_VOICE_AGENT,
  CallMode,
  DEFAULT_CALL_MODE,
  DictationEngineSchema,
  DictationSetting,
  MeetingEngine,
  SpeechToTextEngine,
  VoiceAgentSetting,
  VoiceCatalog,
  VoiceTones,
  VideoSharpness,
  HandsFreeFollowUpSeconds,
  DEFAULT_VIDEO_SHARPNESS,
  DEFAULT_CALL_COST_WARN_USD,
  DEFAULT_CALL_COST_AUTO_STOP_USD,
} from './audio.js';
import {
  RecentVoice,
  VOICE_MATCH_THRESHOLD,
  VOICE_TRUSTED_DEVICES_MAX,
  VoiceProfileAccess,
  VOICE_PROFILES_MAX,
  VOICEPRINT_DIM,
  VoiceProfile,
} from './voice-profiles.js';
import { DEFAULT_MEETING_MODEL } from './meeting-prompts.js';
import { DEFAULT_GOAL_MODEL } from './goal-prompt.js';
import {
  DEFAULT_MEETING_RESEARCH_SECONDS,
  DEFAULT_MEETING_SETTINGS,
  MeetingNotesOp,
  MeetingSettings,
  MeetingActionKind,
  MeetingState,
  MeetingWriteup,
} from './meeting.js';
import { SnoozeRecord } from './snooze.js';
import { GoalPhase, GoalSetInput, GoalSetView, GoalTriggerKind, ReminderEvery } from './goals.js';
import {
  CLOUD_STT_ENGINES,
  CLOUD_TTS_ENGINES,
  DirectCallSetup,
  DirectSttEngine,
  DirectTtsEngine,
  DirectTtsSound,
  SpeechEngineReport,
} from './direct-call.js';
import { ContextManifest } from './prompts/context.js';
import { PromptOverrides, PromptOverridesPatch } from './prompts/types.js';
import { DEFAULT_WATCH_CHECK_IN_MINUTES } from './watch-check-in-prompt.js';
import { ANTHROPIC_WORKSPACE_ID, ProviderKeyCheck, ProviderKeyId } from './provider-keys.js';
import { HostVoiceLimit } from './providerLimit.js';
import { HostTtsVoices, TtsBackendId } from './tts.js';
import { AutoJobSettings, DEFAULT_AUTO_JOBS } from './autoJobs.js';
import { AcpAgentConfig, parseAcpModel } from './acpAgents.js';
import { MODEL_ENDPOINT_ID, ModelEndpoints } from './modelEndpoints.js';
import {
  BACKEND_IDS,
  PROVIDERS,
  accountsKeyForModel,
  providerForModel,
  type ProviderId,
} from './providers.js';
import {
  HookDecision,
  HookImages,
  HookKind,
  HookPrompt,
  HookRunResult,
  HookScript,
} from './hooks.js';

/**
 * WebSocket close codes the hub uses (spec/03 § Wire protocol). They are part
 * of the protocol, not an implementation detail of the server: a surface has to
 * tell "the link dropped, retry" from "your credential was REFUSED, stop and
 * re-pair", and the code is how it knows. Retrying a refusal reports
 * "reconnecting" for ever while the server has already said no.
 */
export const CLOSE_MALFORMED_FRAME = 4400;
export const CLOSE_AUTH_FAILED = 4401;
/**
 * The CLOSE_AUTH_FAILED reasons that do not mean the credential is dead. Every
 * other reason does (`revoked`, `invalid credential`, a revocation's own
 * reason). A surface reads these by exact match: `expired` is a credential that
 * aged out and can be renewed (`POST /api/auth/renew`, keeping the pairing);
 * `error` is the server failing while it checked the hello, so the surface
 * dials again. Older phones treat both as refusals.
 */
export const AUTH_CLOSE_REASONS = {
  expired: 'credential expired',
  error: 'auth error',
} as const;

/**
 * What a surface signs with the device key it paired with to renew its
 * credential (`POST /api/auth/renew`, spec/10 § Renewal): the credential it
 * holds, and the time in unix seconds, which the server allows a few minutes
 * either way of its own.
 */
export function renewalProofMessage(credential: string, at: number): string {
  return `patch-renew\n${credential}\n${at}`;
}

/**
 * What a surface signs with its device key to bind its credential to that key
 * (`POST /api/auth/device-key`, spec/10 § Renewal): the credential it holds,
 * the key, and the time in unix seconds. Proves the surface holds the private
 * half of the key it names.
 */
export function deviceKeyProofMessage(credential: string, publicKey: string, at: number): string {
  return `patch-device-key\n${credential}\n${publicKey}\n${at}`;
}

/**
 * What an app signs with its device key to answer the server's challenge as it connects
 * (`auth.challenge`, spec/10 § Proof of the device key).
 */
export function connectionProofMessage(credential: string, challenge: string): string {
  return `patch-connection\n${credential}\n${challenge}`;
}

/**
 * What an app signs with its device key to vouch for its REST calls, sent on them as
 * `<at>.<signature>` in `DEVICE_PROOF_HEADER`: the credential it calls with, and the time in unix
 * seconds, which the server allows a few minutes either way of its own.
 */
export function requestProofMessage(credential: string, at: number): string {
  return `patch-request\n${credential}\n${at}`;
}

/** How far from now the time in a proof may be for an app to sign it, in seconds. */
const PROOF_FOR_NOW_SECONDS = 60;

/**
 * Whether `message` is one of the four proofs above and vouches only for now: it names a time
 * within a minute of `now`, or answers a challenge, which the server uses once.
 */
export function isProofForNow(
  message: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  if (/^patch-connection\n[\w.-]+\n[\w-]+$/.test(message)) return true;
  const timed =
    /^(?:patch-(?:renew|request)\n[\w.-]+|patch-device-key\n[\w.-]+\n[\w-]+)\n(\d+)$/.exec(message);
  return timed !== null && Math.abs(now - Number(timed[1])) <= PROOF_FOR_NOW_SECONDS;
}
export const DEVICE_PROOF_HEADER = 'x-patch-device-proof';
/** The 403 of a call that needs a person's app, from a sign-in that proves its key, with no good proof on it. */
export const NEEDS_PROOF_ERROR = 'needs_device_proof';

/**
 * The hello this surface sent does not meet the current protocol: it is too old
 * (a bundle or app that predates a required field). Every hello schema refusal
 * closes with this code and CLIENT_TOO_OLD_REASON; the client updates itself
 * (web/desktop reload for the current bundle, Android applies the OTA) and
 * never redials the same hello.
 */
export const CLOSE_CLIENT_TOO_OLD = 4426;
export const CLIENT_TOO_OLD_REASON = 'client too old, update';
/**
 * The server is shutting down to restart (a deploy or self-update). Unlike
 * CLOSE_AUTH_FAILED this IS retryable: surfaces keep dialling, but tell the
 * person the server is updating rather than showing a bare "Reconnecting…".
 */
export const CLOSE_SERVER_RESTARTING = 4503;

/** Close reason for CLOSE_SERVER_RESTARTING; carries the version when it is known. */
export function restartingReason(version?: string | null): string {
  return version ? `server restarting into ${version}` : 'server restarting';
}

/** The version a going-away notice says the server is restarting into, or null. */
export function restartingVersion(reason: string | undefined): string | null {
  const m = /^server restarting into (\S+)$/.exec(reason ?? '');
  return m ? m[1]! : null;
}

/** After a going-away notice, clients retry at this flat interval until the server is back. */
export const RESTART_RETRY_MS = 250;
/** How long a going-away notice stays 'Restarting' before the state falls back to Offline. */
export const RESTART_WINDOW_MS = 90_000;

// ---------------------------------------------------------------------------
// Shared atoms

export const ChatActivity = z.enum(['idle', 'running', 'awaiting-permission', 'errored']);
export type ChatActivity = z.infer<typeof ChatActivity>;

/**
 * Who started a turn (spec/09 § Whose turn it was). `user` is a person putting
 * a turn in — any surface's composer, voice, a fork or a side thread.
 * `host` is the host starting a turn for the chat on its own: a self-wake
 * firing, the todo list advancing, another agent's `patch_send_to` landing.
 *
 * It exists so the server can tell a chat finishing work the user is waiting on
 * from a background loop ticking over, and only ring the doorbell for the
 * former. A retry inherits the origin of the turn it retries.
 */
export const TurnOrigin = z.enum(['user', 'machine']);
export type TurnOrigin = z.infer<typeof TurnOrigin>;

/**
 * The agent harness a turn ran on (spec/02 § Agent backends). A chat's history
 * is Patch's own and outlives any one harness (spec/04 § History), so the
 * history log names which one produced each turn and session.
 */
export const HarnessId = z.enum(PROVIDERS.map((p) => p.id) as [ProviderId, ...ProviderId[]]);
export type HarnessId = z.infer<typeof HarnessId>;

/**
 * Where an entry came from in the provider's own store — a Claude uuid, a Codex
 * item id (spec/01 § Chat record). It is how native edit and rewind find their
 * place; Patch never reads the provider's store through it for display.
 */
export const NativeRef = z
  .object({
    harness: HarnessId,
    sessionId: z.string().min(1),
    id: z.string().min(1),
  })
  .strict();
export type NativeRef = z.infer<typeof NativeRef>;

/**
 * On a logged entry a host sends the server: the provider's own id for it. The
 * server keeps it in the record and never relays it to surfaces, so a surface
 * that does not know it is unaffected.
 */
const nativeRefField = { nativeRef: NativeRef.optional() };

/**
 * On a logged entry a surface is sent: the entry carries a provider id, so an
 * edit or side thread can fork at it (`forkPointIndex`). Set by the server in
 * place of the id itself, which it never relays.
 */
const branchableField = { branchable: z.literal(true).optional() };

/**
 * On a logged entry a host sends the server: the branch (track) the entry is on
 * (spec/04 § Branching). The server keeps it beside the entry, builds each
 * branch's track from it, and never relays it to surfaces.
 */
const recordBranchField = { branchId: z.string().min(1).optional() };

/** How a turn ended, as the host's log records it. */
export const TurnOutcome = z.enum(['completed', 'stopped', 'failed', 'interrupted']);
/** Why a turn ended, as the host stated it. `interrupted` is a newer message cutting it off; `cut-off` is the machine going down. */
export const TurnEndCause = z.enum(['completed', 'stopped', 'interrupted', 'failed', 'cut-off']);
export type TurnEndCause = z.infer<typeof TurnEndCause>;
/**
 * Who a `stopped` end belongs to: `user` pressed Stop; `other` is a manager, agent, CLI, loop-guard
 * or archive stop. Carried beside the cause wherever an end travels, and only on a stop.
 */
export const StoppedBy = z.enum(['user', 'other']);
export type StoppedBy = z.infer<typeof StoppedBy>;
export type TurnOutcome = z.infer<typeof TurnOutcome>;

/**
 * Which harness a model id belongs to — the one client-safe copy of the
 * `openai/` prefix check (`packages/host/src/codexAccounts.ts`'s
 * `isCodexModel`, which callers on the host side keep using; this is the
 * same rule for surfaces, which have no reason to depend on `@patch/host`
 * just for a string prefix). Used by a surface's model picker to tell a
 * same-provider model change from a cross-provider one (spec/04 § History —
 * the provider-switch confirmation).
 */
export function harnessForModel(model: string | null | undefined): HarnessId {
  return providerForModel(model);
}

// `deleted` is a recoverable soft-delete (spec/04 § Lifecycle, spec/14 §
// Chat lifecycle): a deleted chat leaves the active list into the sidebar's
// _Deleted_ section and can be restored back to `active`. Nothing is
// hard-deleted from the surface.
export const ChatStatus = z.enum(['active', 'archived', 'errored', 'deleted']);
export type ChatStatus = z.infer<typeof ChatStatus>;

// What a chat is TO THE USER right now — the one fact the sidebar draws a row
// from (spec/04 § Current status).
//
// Three of these put a chat in the list and one keeps it out, which is the
// whole point: a host running twenty overnight jobs must be able to say which
// one or two of them are worth a person's morning.
//
//   `question`  Paused on the USER, and cannot proceed without them. An answer,
//               a decision, or a thing only a person can do in the world —
//               `patch_ask_human` sets this, because "I need you to plug the
//               drive in" and "I need you to pick one" are the same fact about
//               the chat: it is blocked on you.
//   `report`    NOT blocked, but the agent has elected to say this one is worth
//               seeing. The only kind an agent chooses for itself, which is
//               what makes it the one whose bar has to be written into each
//               job's own prompt.
//   `complete`  Finished, nothing outstanding, nothing for the user. Stays
//               wherever it was — a hidden job that ends `complete` stays
//               hidden. Silence is the default and costs the user nothing.
//
// A permission prompt is the fourth way into the list, but it is not a kind:
// it is a live request the chat is holding, derived from `pendingPermissions`
// rather than declared.
//
// Notifications are INDEPENDENT of all of this. A chat may notify as often as
// it has something to say and never appear in the list; appearing in the list
// fires nothing on its own. Welding the two is what left a hidden job with only
// two options, silence or an interruption.
export const StatusKind = z.enum(['question', 'report', 'complete']);
export type StatusKind = z.infer<typeof StatusKind>;

/**
 * The chat's pending self-wake (`02-host.md` § Self-wake) as surfaces see it:
 * the message the host will deliver back into this chat and when. Carried on
 * `chat.state` so a scheduled future turn is never invisible — surfaces render
 * it as a bar above the chat with a live countdown to `fireAt` and the message
 * (patch/todo.md — "cron should be visible in a bar above the chat").
 */
export const PendingWake = z
  .object({
    /** The message the host will deliver back into the chat (unprefixed). */
    message: z.string().min(1),
    /** Absolute fire time (ms epoch). */
    fireAt: z.number().int(),
    /** Optional validity cutoff (ms epoch) — the wake is dropped past this. */
    notAfter: z.number().int().optional(),
    /**
     * Recurring interval (ms) — present means this is a LOOP: the host
     * re-arms `fireAt = now + every` on every fire instead of clearing it
     * (`02-host.md` § Self-wake, "One-shot + loop"). Absent means the
     * ordinary one-shot self-wake. Surfaces use this to decide whether to
     * render a stop control — a loop is user-stoppable, a plain one-shot
     * wake is not (`14-design-web.md` § Wake bar).
     */
    every: z.number().int().positive().optional(),
    /**
     * Present (and `true`) only while a loop's tick is being absorbed
     * because the chat's turn is already running (`02-host.md` § Self-wake,
     * "count the interval from the end of the turn") — `fireAt` is stale
     * until the host arms the next one once that turn ends. Surfaces show
     * "waiting for current turn" instead of a countdown to a time that
     * isn't real yet, and no QUEUED wake bubble.
     */
    waiting: z.literal(true).optional(),
  })
  .strict();
export type PendingWake = z.infer<typeof PendingWake>;

/**
 * What a chat still has pending, as a listing or a peek shows it: a chat with any
 * of these is waiting, not finished. `watches` and `agents` are `null` when the
 * host does not report them, which is not zero.
 */
export const ChatInFlight = z
  .object({
    wake: PendingWake.nullable(),
    /** The open goal set: the goal being worked on and the phase the set is in. */
    goal: z.object({ title: z.string(), phase: GoalPhase }).strict().nullable(),
    watches: z.number().int().nonnegative().nullable(),
    agents: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type ChatInFlight = z.infer<typeof ChatInFlight>;

/**
 * Discriminator for `chat.error` payloads. The codes are stable and
 * surface-meaningful — surfaces decide whether to offer "fresh start"
 * (claude_session_invalid / claude_session_missing), "log in again"
 * (claude_oauth_missing) etc. `folder_missing` is raised when a resumed
 * chat's pinned folder no longer exists on disk (spec/04 ## Resume).
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const ChatErrorCode = openEnum([
  'folder_not_found',
  'chat_not_found',
  'sdk_error',
  'claude_session_invalid',
  'claude_session_missing',
  'folder_missing',
  'claude_oauth_missing',
  // The ChatGPT/Codex counterpart: no ChatGPT login on the host is usable (never
  // signed in, or the sign-in expired). Surfaces offer a button to sign in again.
  'chatgpt_login_required',
  // An ACP agent refused to start a session for want of a sign-in or key.
  'acp_agent_signed_out',
  // The host↔server link dropped mid-turn (host restart, network blip,
  // deploy churn). The host that owned the in-flight turn is gone, so its
  // completion/activity event will never arrive — the server resolves the
  // stuck chat to `errored` with this code so the UI unsticks instead of
  // spinning forever (spec/04 ## Activity, spec/12). NO FALLBACK / fail loud.
  'daemon_unavailable',
  // spec/04 § Branching — a `chat.fork_request` named a `seq` that is not a
  // user turn in this chat's transcript, so there is nothing to fork FROM.
  // NO FALLBACK to forking at the end (that would silently run the edit as an
  // ordinary new message on the current track).
  'fork_point_not_found',
  // spec/04 § Branching — a `chat.branch_switch_request` named a branch this
  // chat does not have, or one whose first turn hasn't produced a session id
  // yet, so there is no track to switch TO.
  'branch_not_found',
  // spec/04 § Spawn — a host-addressed frame named a host this account has
  // not registered. Refused at the server ingress with the offending id in the
  // message. NO FALLBACK to the only/attached host: with one host online
  // that substitution is invisible, and with two it silently runs the work on
  // the wrong filesystem.
  'host_not_registered',
  // spec/03 § Host events — a surface frame failed contract validation. The
  // message names the offending field and value, because a frame silently
  // dropped at the ingress is indistinguishable from an edit that did not save.
  'invalid_frame',
  // The server could not decode a frame this surface sent; the message names the field.
  'bad_client_frame',
  // spec/07 § Voice-only app — a voice-only app's credential sent something it is not given.
  'forbidden',
  // spec/02 § Optional components — a component operation named a component
  // that host does not offer. Named, never ignored.
  'component_not_offered',
  // spec/10 § Backend credentials — a credential operation named a backend that
  // host does not have.
  'backend_not_found',
  // spec/02 § Speech set-up — a meeting was started on a host with no speech
  // route chosen. The message names both routes; the surface offers them.
  'speech_not_set_up',
  // spec/04 § Folders — a folder-registry edit named a path that is empty or
  // does not exist on that host.
  'folder_invalid',
  // spec/02 § Claude Code's MCP servers — a change to Claude Code's config was refused (no such server, a file that is not JSON, a file changed under the write).
  'claude_mcp_failed',
  // spec/04 § Folder trust — a chat's folder could not be trusted; the message says why.
  'folder_trust_failed',
  // spec/04 § Folder trust — a chat's folder could not be untrusted; the message says why.
  'folder_untrust_failed',
  // spec/04 § Spawn — a spawn naming no model landed on a host that has
  // never read a model catalogue, so it has no last-used model to take. Said
  // out loud; NEVER silently defaulted to a hard-coded model id.
  'no_model_catalogue',
  // spec/02 § Provider settings — the Claude Code settings text is not a JSON object.
  // A spawn or account lock named a preferred account the host has no stored account for.
  'account_not_found',
  // spec/04 § Model — a `chat.model_request` named a model this host's
  // catalogue does not offer. The chat stays on the model it was already
  // running; NEVER rounded to a near match or dropped to the host's last-used.
  'unknown_model',
  // spec/04 § Model — a `chat.model_request` named a model of ANOTHER
  // provider. A chat keeps one provider for its life; a provider switch starts
  // a new linked chat (`POST /api/chats/:id/continue`), so the host refuses
  // the change and the chat stays on its model.
  'provider_switch_needs_new_chat',
  // spec/02 § Permission mode — Claude Code resolved the turn onto a DIFFERENT
  // permission mode than the one the chat was given, because the one asked for
  // is unavailable to it (an old `claude` build, or a model that does not
  // support the mode). Claude Code substitutes another mode silently, which
  // for most targets (`default` in practice) asks for approval on every tool
  // call — fatal for an unattended job chat, and invisible, since the chat
  // just sits there looking busy. The turn is refused and the substitution
  // named. NO FALLBACK: patch never runs a turn in one of these modes nobody
  // chose. `plan` is the one substitution target this code never fires for —
  // it is not a dead end, so it runs on and is recorded as an ordinary
  // mode-change instead (`permissionModeChange`/`permissionModeChangeAutomatic`
  // on `chat.message`).
  'permission_mode_downgraded',
  // spec/04 § History — the host could not append to the chat's own history
  // log, so the turn stops rather than carry on showing things the chat will
  // not remember.
  'history_write_failed',
  // spec/04 § History — "switch and compact" asked the outgoing session to
  // write its own handoff before a provider switch, and that failed (OAuth
  // miss, SDK error, timeout, empty reply). NO FALLBACK to the full native
  // reconstruction instead: the user asked for the cheap path specifically,
  // and silently running the expensive one instead would hide that their
  // request didn't happen. The switch itself does not run; sending again
  // retries the whole thing.
  'switch_compact_failed',
  // spec/04 § Send back; spec/14 § Side threads panel — a `chat.send_back_request`
  // named a branch with no parent (the root), or one that has already sent
  // back once. Mirrors the refusal the `patch_send_back` tool itself gives.
  'send_back_failed',
  // spec/04 § Effort — a `chat.effort_request` landed on a chat whose current
  // model is not on the Claude backend. The chat's effort is unchanged; NEVER
  // silently dropped.
  'effort_not_supported',
  // spec/04 § Handoff budget — a provider switch whose handoff cannot fit the
  // target model even as a ledger alone, refused BEFORE any request. The chat
  // stays on the model it was on; the error offers retry, switch back and a
  // linked fresh chat.
  'handoff_too_large',
  // spec/04 § Handoff budget — the target rejected the handoff as over its
  // context window, once again after one tighter re-plan. Same recovery actions.
  'handoff_overflow',
  'fork_empty_message',
  'capability_unsupported',
  // spec/12 § Host-offline UX — a message the server held for an offline host
  // waited the full holding time (`HELD_INPUT_MAX_AGE_MS`) and was not
  // delivered. Said in the chat it was sent to; never dropped in silence.
  'held_message_expired',
  // spec/01 § Host inbox — the server could not write a message to its disk, so
  // it did not accept it. Nothing was sent; the sender may try again.
  'input_not_saved',
  // spec/16 § Who is speaking — a message from a screen that does not trust everyone. It
  // cannot tell who is using it, so nothing was sent.
  'speaker_not_trusted',
  // spec/01 § Host outbox — the server would not record an entry a host sent for this
  // chat; it was set aside in the server's dead-letter file and the chat carries on.
  'record_refused',
  // spec/12 § How a turn ends — the provider process exited with no result and no
  // error. Said by the host as a fact; `message` is empty (Patch adds no words).
  'turn_stopped',
  // spec/03 § Cross-chat tools — a `patch_send_to` named an archived chat without `confirmArchived`; nothing was sent.
  'target_archived',
  // spec/03 § Cross-chat tools — a `patch_spawn` made the chat but could not arm its goal.
  'goal_failed',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type ChatErrorCode = (typeof ChatErrorCode.options)[number];

/**
 * What the provider said about a failure, verbatim. `text` is its own error
 * text; `status` and `type` appear only where the provider stated them (an HTTP
 * status, an `error.type`). `name` is the provider the chat uses.
 */
export const ProviderError = z
  .object({
    name: z.string().min(1),
    status: z.number().int().optional(),
    type: z.string().optional(),
    text: z.string(),
  })
  .strict();
export type ProviderError = z.infer<typeof ProviderError>;

/**
 * Chat error codes that mean "try later" rather than the outcome of a turn: the
 * request is held and sent again, and the status line says why. A transcript
 * never draws one. Keep this list to codes that resolve themselves.
 */
export const TRANSIENT_CHAT_ERROR_CODES: readonly ChatErrorCode[] = ['daemon_unavailable'];

/** True when `code` names a self-resolving control-plane notice (see above). */
export function isTransientChatError(code: string | undefined): boolean {
  return code !== undefined && (TRANSIENT_CHAT_ERROR_CODES as readonly string[]).includes(code);
}

export const NotifyChannel = z.enum(['push', 'desktop', 'speakers']);
export type NotifyChannel = z.infer<typeof NotifyChannel>;

export const NotifyPriority = z.enum(['silent', 'normal', 'urgent']);
export type NotifyPriority = z.infer<typeof NotifyPriority>;

export const ClientType = z.enum([
  'surface-cli',
  'surface-web',
  'surface-desktop',
  'surface-mobile',
  'surface-voice-device',
  'host',
]);
export type ClientType = z.infer<typeof ClientType>;

export const MessageRole = z.enum(['user', 'assistant', 'system']);
export type MessageRole = z.infer<typeof MessageRole>;

/**
 * Composer attachments (spec/14 § Composer, spec/15 § Composer —
 * "Attachments (images + files)"). A `chat.input` / `chat.message` may carry a
 * short list of attachment REFS — never the bytes. The bytes are uploaded
 * out-of-band to `POST /api/chats/:chatId/attachment` (multipart), which stores
 * the file, hands a copy to the host (so Claude can read it by path), and
 * mints the `id`. The ref is what rides the wire; a surface renders it inline by
 * fetching `GET /api/chats/:chatId/attachment/:id`.
 *
 * `kind` is `'image'` when the file's mime type is `image/*` (rendered inline as
 * a thumbnail/picture) and `'file'` otherwise (rendered as a chip/link). Kept
 * separate from `mimeType` so a surface can branch on render style without
 * re-parsing the mime.
 */
export const AttachmentKind = z.enum(['image', 'file']);
export type AttachmentKind = z.infer<typeof AttachmentKind>;

export const AttachmentRef = z
  .object({
    /** Server-minted id (ULID). Addresses the file at `/api/chats/:chatId/attachment/:id`. */
    id: z.string().min(1),
    /** Original filename (for display + the on-disk name Claude reads). */
    name: z.string().min(1),
    mimeType: z.string().min(1),
    kind: AttachmentKind,
  })
  .strict();
export type AttachmentRef = z.infer<typeof AttachmentRef>;

/** Upper bound on attachments per turn — matches the server multipart `files` limit. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

/**
 * An `AttachmentRef` that isn't attached to a chatId yet — it lives on a
 * composer or new-chat DRAFT (spec/14 & spec/15 § Composer → Attachments).
 * `url` rides explicitly (unlike a sent message's `AttachmentRef`, whose
 * surface already has the chatId to build `/api/chats/:chatId/attachment/:id`
 * from) because the two draft kinds serve their bytes from different routes —
 * `/api/chats/:chatId/attachment/:id` for a composer draft (the chat already
 * exists), `/api/new-chat-drafts/:draftId/attachment/:id` for a new-chat
 * draft (it doesn't) — and a surface rendering the chip has no other way to
 * know which.
 */
export const DraftAttachmentRef = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    mimeType: z.string().min(1),
    kind: AttachmentKind,
    url: z.string().min(1),
  })
  .strict();
export type DraftAttachmentRef = z.infer<typeof DraftAttachmentRef>;

/**
 * A single item on a chat's todo list (patch/todo.md § Features to add — "todo
 * list"). The host mirrors the agent's native TodoWrite list onto chat state
 * so surfaces can render it, and uses it to keep the agent focused: when a turn
 * settles with items still pending, it fires the next one back as a fresh turn.
 * `text` is the item's content; `status` mirrors TodoWrite's own lifecycle.
 */
export const TodoItem = z
  .object({
    text: z.string().min(1),
    status: z.enum(['pending', 'in_progress', 'completed']),
    /**
     * Files the user attached when queueing the item from the composer ("Add to
     * todo list"). Refs only, uploaded like composer attachments; the host
     * sends them with the item's turn when it fires, so an item can stand in
     * for a full prompt.
     */
    attachments: z.array(AttachmentRef).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  })
  .strict();
export type TodoItem = z.infer<typeof TodoItem>;

// ---------------------------------------------------------------------------
// Session events (server/host → surfaces)

/**
 * Routing envelope field present on host→server events that answer ONE
 * surface rather than being fanned out (a reply to a surface's own request).
 * The server's `onHostEvent` reads it to route to that surface, then STRIPS it
 * before forwarding (so surfaces never see it). History is not one of these:
 * surfaces read history only from the server (spec/03 § Chat history).
 */
const forSurfaceIdField = { forSurfaceId: z.string().min(1).optional() };

// ---------------------------------------------------------------------------
// Host addressing (spec/03 § Host events, spec/02 § Host identity)
//
// There is no longer "the host" — there are N hosts, each running one. Every
// event that describes, addresses, or originates from a host names it with
// `hostId`. A frame that omits it is rejected by validation rather than
// routed to whichever host happens to be attached (NO FALLBACK): silently
// picking a host is how a chat ends up running on the wrong filesystem.

/** A registered host's stable id, issued at registration (spec/02 § Host identity). */
export const HostId = z.string().min(1);
export type HostId = z.infer<typeof HostId>;

/** Required host addressing, spread into every host-scoped frame. */
const hostIdField = { hostId: HostId };

/**
 * Host addressing on a frame whose chat ALREADY pinned its host at
 * `chat.spawned`. Producers always set it; it stays optional so a frame built
 * from a partial state can omit it.
 */
const hostIdOptionalField = { hostId: HostId.optional() };

export { PermissionMode };

/**
 * Claude's thinking-effort levels (spec/02 § Agent backends, spec/04 §
 * Effort), taken as-is from the SDK's own `EffortLevel`. Claude-backend only
 * — Codex has no equivalent option on this wire, so a chat on that backend
 * has no effort to set.
 */
export const EffortLevel = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type EffortLevel = z.infer<typeof EffortLevel>;

/**
 * The Claude Code backend's id (spec/02 § Agent backends: "The backend in use
 * is Claude Code"). It lives in the wire package because every credential,
 * catalogue entry and account report on the protocol is keyed by backend id —
 * a surface has to name a backend to connect one, so it needs the id the
 * host will recognise. Adding a second backend must not be a breaking wire
 * change, which is why these are ids and not a boolean.
 */
export const CLAUDE_BACKEND_ID = 'claude-code';

/**
 * A host's question-expiry window (spec/02 § Questions are not approvals), in
 * seconds, and the bounds the setting is clamped to on the wire.
 *
 * The floor exists because the window has to be long enough to read the
 * question in: below a few seconds the card would expire while it was still
 * being drawn. The ceiling keeps a mistyped value from being indistinguishable
 * from the feature being off, which is what the separate on/off flag is for.
 */
export const QUESTION_EXPIRY_SECONDS_DEFAULT = 600;

/** The small-job model list a fresh account starts with (spec/02 § Small jobs). */
export const DEFAULT_SMALL_JOB_MODELS: readonly string[] = [
  'claude-haiku-5-5',
  'claude-sonnet-5-5',
];

/**
 * A small-job model list as typed, comma-separated with the set model first.
 * Says why a list is refused (an empty entry, a model named twice) rather
 * than fixing it up.
 */
export function parseSmallJobModels(raw: string): { models: string[] } | { error: string } {
  const models = raw.split(',').map((m) => m.trim());
  if (models.some((m) => m === '')) return { error: 'Name each model, with no empty entry' };
  if (new Set(models).size !== models.length) return { error: 'A model is named twice' };
  return { models };
}

export const QUESTION_EXPIRY_SECONDS_MIN = 5;
export const QUESTION_EXPIRY_SECONDS_MAX = 3600;

/** An agent backend provisioned on a host (spec/02 § Agent backends). */
export const HostBackend = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    /** The resolved backend executable's version; null until it resolves. */
    version: z.string().min(1).nullable(),
    state: z.enum(['present', 'installing', 'absent', 'logged-out', 'failed']),
    /** Why `failed`/`absent`, verbatim. Absent otherwise. */
    error: z.string().min(1).optional(),
  })
  .strict();
export type HostBackend = z.infer<typeof HostBackend>;

/** State of one optional component on one host (spec/02 § Optional components). */
export const HostComponentState = z.enum(['not-installed', 'downloading', 'installed', 'failed']);
export type HostComponentState = z.infer<typeof HostComponentState>;

export const HostComponent = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    /** Download size in bytes, so a surface can say "340 MB" before starting. */
    bytes: z.number().int().nonnegative(),
    state: HostComponentState,
    /** 0..1 while `downloading`. */
    progress: z.number().min(0).max(1).optional(),
    error: z.string().min(1).optional(),
  })
  .strict();
export type HostComponent = z.infer<typeof HostComponent>;

/**
 * Set while the chat is a `patch_agent` subagent: the chat it reports to. A subagent is an ordinary chat
 * that is kept out of every list, count and notification; the field is absent once it is spun off.
 */
const subagentOfField = z.string().min(1).optional();

export const ChatSpawnedEvent = z
  .object({
    type: z.literal('chat.spawned'),
    chatId: z.string().min(1),
    /** The host this chat is pinned to, fixed for the chat's lifetime. */
    ...hostIdField,
    folder: z.string().min(1),
    parentChatId: z.string().min(1).optional(),
    /** The parent chat's name when the host knows it, so a surface that has not loaded the parent can still name it. */
    parentChatName: z.string().optional(),
    subagentOf: subagentOfField,
    /** Position in the account feed; set by the server on what it sends surfaces. */
    feedPos: z.number().int().nonnegative().optional(),
    ...forSurfaceIdField,
    /**
     * The job whose `spawn` action created this chat (spec/08 § Action), or
     * absent for a chat spawned by a user/surface. Server-populated only —
     * the host has no notion of jobs — so a host never sets it.
     */
    jobId: z.string().min(1).optional(),
    /**
     * The model this chat resolved to at spawn (spec/04 § Spawn) — the
     * request's named model, else the host's last-used one. Fixed for the
     * chat's life, same as `folder`. Absent on a host with no model catalogue
     * configured: the chat still spawns, it just has no model to report.
     */
    model: z.string().min(1).optional(),
  })
  .strict();
export type ChatSpawnedEvent = z.infer<typeof ChatSpawnedEvent>;

/** Whether the agent compacted on its own or the user asked for it. */
export const CompactionTrigger = z.enum(['auto', 'manual']);
export type CompactionTrigger = z.infer<typeof CompactionTrigger>;

/**
 * The figures behind a context compression (spec/02 § Context compression),
 * carried on the `system` `chat.message` that marks the boundary. `postTokens`
 * and `durationMs` are optional because the SDK does not always report them —
 * a surface omits what it wasn't given rather than showing a guess.
 */
export const MessageCompaction = z
  .object({
    trigger: CompactionTrigger,
    preTokens: z.number().int().nonnegative(),
    postTokens: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().optional(),
  })
  .strict();
export type MessageCompaction = z.infer<typeof MessageCompaction>;

/**
 * The chat a message came from (`patch_send_to`, a call's send to chat). The server states it from
 * its own record of the sending chat, so it is never read out of a message's text.
 */
export const ChatSender = z
  .object({
    chatId: z.string().min(1),
    /** The sending chat's name when it sent; null when it had none. */
    title: z.string().nullable(),
  })
  .strict();
export type ChatSender = z.infer<typeof ChatSender>;

export const ChatMessageEvent = z
  .object({
    type: z.literal('chat.message'),
    chatId: z.string().min(1),
    role: MessageRole,
    content: z.string(),
    seq: z.number().int().nonnegative(),
    /**
     * Attachments carried by a user turn (spec/14 & spec/15 § Composer). Refs
     * only — surfaces render each inline by fetching
     * `GET /api/chats/:chatId/attachment/:id`. Additive/optional so existing
     * text-only messages are unchanged.
     */
    attachments: z.array(AttachmentRef).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
    /**
     * Echo of the `localId` the surface sent on `chat.input`, on the PERSISTED
     * user turn. A surface renders its own message optimistically the instant
     * it sends, and reconciles the persisted copy against this id. Without it
     * there was nothing to match on, so both copies rendered and every first
     * message appeared twice — the schema being `.strict()` meant the host
     * could not send the field even though the surface's contract required it.
     * Absent on assistant turns, and on user turns with no originating surface
     * (a trigger, a replay of an older transcript).
     */
    localId: z.string().min(1).optional(),
    /**
     * Present ONLY on a voice agent's reply that is still being spoken or was
     * cut off (spec/07 § Barge-in): the words of the reply that were never
     * said. `content` is exactly what was heard; this is what follows it, for a
     * surface to show greyed. It is for display only and is never part of the
     * record the agent, search or the voice's own history read. Absent once a
     * reply has been spoken in full. Additive/optional: a surface that does not
     * know it shows `content` alone.
     */
    unspoken: z.string().min(1).optional(),
    /**
     * What this message is, when it is transcript furniture rather than a person's message or the
     * agent's reply (spec/03 § System lines): one typed fact a surface words with `describeLine`.
     * The fields below it that say the same thing (`compaction`, `permissionModeChange`,
     * `accountSwitch`, `hostOffline`, `sessionGone`, `handoffLink`, `sessionChange`, `jobTrigger`,
     * `hookTrigger`, `goalTrigger`, `error`) are still written beside it. A `line` this build cannot
     * read (a type added after it) is dropped on parse, so the message still arrives and a surface
     * draws its `content`.
     */
    line: SystemLine.optional().catch(undefined),
    /**
     * Present ONLY on a user message another chat sent: which chat. Written by the host from the
     * `chat` source the server stamped. A surface that does not know it draws the message's
     * `trigger` line.
     */
    from: ChatSender.optional(),
    /**
     * Present ONLY on a user message a Pad, a view or an MCP app wrote: which. Written by the host
     * from the source the server stamped. It is beside the `trigger` line, not on it, because a
     * surface that does not know it must still read that line.
     */
    panel: Panel.optional(),
    /**
     * Present ONLY on the `system` message marking a context compression
     * (spec/02 § Context compression). Additive/optional for the same reason as
     * `attachments`: a host older than the server never sends it, and the
     * message it does send still validates.
     */
    compaction: MessageCompaction.optional(),
    /**
     * Present ONLY on the `system` message marking a change of this chat's
     * permission mode made part-way through the conversation (spec/02 §
     * Permission mode) — the mode the chat moved TO. Additive/optional for the
     * same reason as `compaction`: a host older than the server never sends
     * it, and the message it does send still validates. It rides on
     * `chat.message` rather than taking an event type of its own so a surface
     * that has not been updated still renders the record as the plain system
     * line its `content` already reads as, instead of refusing the frame.
     */
    permissionModeChange: PermissionMode.optional(),
    /**
     * Rides alongside `permissionModeChange`, `true` only when Claude Code
     * made the change itself rather than the mode control (spec/02 §
     * Permission mode's plan-mode exception — the one substitution target
     * that runs on instead of erroring the chat). Absent for a change made
     * from the mode control, and absent whenever `permissionModeChange` is.
     */
    permissionModeChangeAutomatic: z.literal(true).optional(),
    /**
     * Present ONLY on the `system` line marking a turn that ran on a different
     * account because the one before had run out of credit (spec/10 § Backend
     * credentials — which account a turn ran on). `from`/`to` are account
     * labels; `until` is when `from` comes back, when it said. A surface renders
     * `until` in the reader's own zone; `content` reads without it.
     */
    accountSwitch: z
      .object({
        from: z.string().min(1),
        to: z.string().min(1),
        until: z.number().int().optional(),
      })
      .strict()
      .optional(),
    /**
     * Present ONLY on a user turn the host is RE-SENDING on the user's behalf
     * — a turn a host restart cut in half and `resumeInterruptedTurns` put
     * back, or a rung of the SDK-error retry ladder (spec/12 § A turn is owed
     * until it settles). It carries the `seq` of the ORIGINAL user message for
     * that turn, so a surface folds this copy into the bubble already on screen
     * instead of drawing the same message a second time.
     *
     * It is the ORIGINAL's seq on every rung, never the previous rung's: a turn
     * retried three times is one bubble with three attempts hanging off it, not
     * a chain of three bubbles.
     *
     * A surface NEVER sends this — a user retyping the same thing is a new turn,
     * not an attempt at an old one.
     *
     * Additive/optional for the same reason as `compaction`: hosts OTA their
     * host separately from the server, so a host older than the surface
     * never sends it and its frame must still decode.
     */
    retryOfSeq: z.number().int().nonnegative().optional(),
    /**
     * Present ONLY on a user-role turn that a job fired into the chat (spec/08
     * § Action: a `continue`/`message` action's fire into an existing chat,
     * never the `spawn` action's own opening prompt, which has no `chat.input`
     * to carry this and is flagged a different way — spec/14 § Job trigger
     * turn). Set by the host from that turn's `chat.input.source.kind ===
     * 'job'`. A surface renders it as the same quiet transcript furniture as
     * the spawn case rather than a user bubble. Additive/optional for the same
     * reason as `compaction`: a host older than the server never sends it,
     * and the message it does send still validates — it just renders as an
     * ordinary bubble, same as before this field existed.
     */
    jobTrigger: z.literal(true).optional(),
    /**
     * Present ONLY on a user-role turn the host fired because an
     * `agent_response` hook's `block` outcome needs the agent to redo its
     * answer (spec/20-hooks.md § On the agent's response). Carries the
     * blocking hook(s)' own name and analysis — the turn's `content` IS this,
     * verbatim (no invisible injection: what rides to the agent is what the
     * row shows). A surface renders it as the same quiet transcript furniture
     * as a job trigger turn, not a user bubble. Additive/optional for the
     * same reason as `compaction`.
     */
    hookTrigger: z
      .object({
        hooks: z.array(
          z.object({ hookId: z.string().min(1), hookName: z.string().min(1) }).strict(),
        ),
      })
      .strict()
      .optional(),
    /**
     * Present ONLY on a user-role turn the host fired because the chat's
     * goal runner started itself (spec/04 § Goals): `started` when a goal
     * begins, `continue` after a check that finds it not complete. Absent on records written before the field. The turn's `content` IS `reason`,
     * verbatim.
     */
    goalTrigger: z
      .object({ kind: GoalTriggerKind.optional(), reason: z.string() })
      .strict()
      .optional(),
    /**
     * Present ONLY on a user-role turn the host started itself rather than a
     * person (spec/09 § Whose turn it was), mirroring `SendInputOptions.origin`
     * onto the persisted turn — a self-wake firing (spec/02 § Self-wake), a
     * finished-chats delivery to the Manager (spec/06 § Finished chats), a `patch_delegate` subagent's
     * relay into its parent, or the todo list advancing itself. Never 'user',
     * which is the default and so omitted — only ever present as 'machine'.
     * A turn already carrying `jobTrigger`/`hookTrigger`/`goalTrigger` above
     * is more specifically one of those; this is everything else the host
     * started on its own. `patch_activity` (spec/06) reads it to tell these
     * apart from something a person actually typed. Additive/optional for the
     * same reason as `compaction`.
     */
    origin: TurnOrigin.optional(),
    /**
     * Present ONLY on a `system` message whose `content` Claude Code wrote
     * itself and stamped `model: "<synthetic>"` — most often `No response
     * requested.`, the placeholder it puts after a turn that ended with nothing
     * to answer (spec/02 § Per-turn process / warm sessions). It is not the
     * agent speaking, so
     * a surface renders it as a muted line attributed to Claude Code, never as
     * a reply. Additive/optional for the same reason as `compaction`: a surface
     * that does not know it renders the plain system line its `content` reads as.
     */
    synthetic: z.literal(true).optional(),
    /**
     * Present ONLY on the quiet `system` line the host writes when it comes back
     * from an outage (spec/12 § Chat status): which host was away, and from when
     * until when. `content` is empty; a surface draws the line from this.
     */
    hostOffline: z
      .object({
        hostName: z.string().min(1),
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /**
     * Present ONLY on a `system` message that reports a failure the host itself
     * raised (a turn that failed, an unreadable transcript line, a truncated
     * history). It is not the agent speaking, so a surface renders it as an
     * error card (the same one a live `chat.error` draws), never as a plain
     * paragraph. Additive/optional for the same reason as `compaction`.
     */
    error: z.literal(true).optional(),
    /**
     * ms epoch this turn was actually written — the moment Claude Code
     * persisted it (read back off the transcript's own `timestamp` on replay)
     * or the moment the host minted it (a live turn, a rotation/degrade
     * marker). Distinct from a surface's own bookkeeping of when the FRAME
     * arrived over the socket, which is "now" on every replay and therefore
     * useless as a message time (spec/14 § Messages — the per-message meta
     * strip waited for exactly this field rather than show that).
     *
     * Additive/optional for the same reason as `compaction`: a host older
     * than the server never sends it, and the message it does send still
     * validates — a surface simply has nothing to show for that message's
     * time rather than inventing one.
     */
    createdAt: z.number().int().nonnegative().optional(),
    /**
     * Present ONLY on the `system` divider saying the chat's provider session
     * is gone (spec/04 § Resume): the provider deleted it, refused to resume
     * it, or it was never recorded. Patch does not rebuild it, so the model's
     * memory of the chat ends at this divider; the next message starts a new
     * session. Surfaces offer "Start a linked chat" beside it (§ Provider
     * switches). Additive/optional for the same reason as `compaction`.
     */
    sessionGone: z.literal(true).optional(),
    /**
     * Present ONLY on the `system` message marking that the chat moved onto a
     * new harness session — another harness or model, seeded from the chat's
     * own history (spec/04 § History). Written by hosts before linked chats;
     * still read from older records, never written now. `seededMessages` is how many of the
     * chat's messages the new session was given. Additive/optional for the same
     * reason as `compaction`.
     */
    sessionChange: z
      .object({
        harness: HarnessId,
        model: z.string().min(1),
        seededMessages: z.number().int().nonnegative(),
        /**
         * Set only when the new harness couldn't fit the whole track and the
         * oldest records were dropped to make it fit (spec/04 § History —
         * Codex has no auto-compaction of its own for an injected thread).
         */
        trimmedRecords: z.number().int().positive().optional(),
        /**
         * Present when the switch went through the budgeted handoff (spec/04
         * § Handoff budget). `carriedEntries` of `totalEntries` track entries
         * went over verbatim; the rest are readable on demand from
         * `omittedFromSeq`–`omittedToSeq`. `summary` says whether a
         * model-written narrative rode along, and `summaryNote` why not.
         */
        handoff: z
          .object({
            carriedEntries: z.number().int().nonnegative(),
            totalEntries: z.number().int().nonnegative(),
            omittedFromSeq: z.number().int().optional(),
            omittedToSeq: z.number().int().optional(),
            estimatedTokens: z.number().int().nonnegative(),
            availableTokens: z.number().int().nonnegative(),
            summary: z.boolean(),
            summaryNote: z.string().optional(),
            /** True on the divider of an attempt re-planned smaller after an overflow. */
            replanned: z.literal(true).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    /**
     * Present ONLY on the quiet row that says this chat was continued in a
     * linked fresh chat (spec/04 § Handoff budget). Surfaces open `chatId`.
     */
    handoffLink: z
      .object({ chatId: z.string().min(1) })
      .strict()
      .optional(),
    /**
     * Present ONLY on the quiet row a side branch's send-back posts into its
     * parent track (spec/04 § Send back). `fromBranchName` is `null` when the
     * branch was never named. Additive/optional for the same reason as
     * `compaction`.
     */
    branchSendBack: z
      .object({
        fromBranchId: z.string().min(1),
        fromBranchName: z.string().min(1).nullable(),
      })
      .strict()
      .optional(),
    /**
     * Present ONLY on a user message that reached the agent in the middle of a
     * turn, at a tool boundary, rather than starting a turn of its own
     * (spec/04 § Message delivery). The message sits in the transcript at the
     * point the agent saw it. Additive/optional like `compaction`.
     */
    midTurn: z.literal(true).optional(),
    ...nativeRefField,
    ...branchableField,
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatMessageEvent = z.infer<typeof ChatMessageEvent>;

/**
 * Delivery receipt (spec/12 § Guaranteed input delivery). The host emits this
 * the moment it ACCEPTS an input for processing — for BOTH the run-now path and
 * the queued-behind-a-running-turn path, and again on a duplicate-`localId`
 * redelivery (it is a receipt, so the surface's retry gets answered) WITHOUT
 * re-running the turn. It is the positive signal that retires a surface's
 * `pending` state before any output streams, distinguishing "delivered,
 * working" from "lost to a flap / server restart".
 *
 * Carries NO `seq`: it is out-of-band and is NEVER persisted or replayed (unlike
 * every `chat.*` stream event). Correlated to the originating `chat.input`
 * purely by `(chatId, localId)`.
 */
export const ChatInputAckEvent = z
  .object({
    type: z.literal('chat.input_ack'),
    chatId: z.string().min(1),
    /** The originating `chat.input.localId` this ack retires. */
    localId: z.string().min(1),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatInputAckEvent = z.infer<typeof ChatInputAckEvent>;

/**
 * A change a person made, sent as the surface's own record of it: `event` is the frame as it would be sent bare
 * (stop, model, settings, an answer, a queue edit), and `id` is the id the surface chose for the change. The
 * server runs `event` as it would the bare frame, then answers the asking connection with `change.result`
 * naming `id`. Sent only to a server that said `changes` in `auth.ok`; an older one drops the socket on a type
 * it does not know, so the surface sends the bare frame to it instead.
 */
export const ChangeEvent = z
  .object({
    type: z.literal('change'),
    id: z.string().min(1),
    event: z.object({ type: z.string().min(1) }).passthrough(),
  })
  .strict();
export type ChangeEvent = z.infer<typeof ChangeEvent>;

/**
 * The server's answer to a `change`, to the connection that sent it only. `done`: the server took the change and
 * passed it on as the bare frame would have been. `stale`: what it meant is no longer the case (the turn a Stop named
 * has ended), so nothing was done and nothing is owed. `later`: the host it is for cannot be reached, so nothing was
 * done; the surface keeps the change and sends it again when the host is back. `refused`: it was not taken, with
 * `message` why.
 * Sending the same change again is answered again, and does what the bare frame does when sent twice.
 */
export const ChangeResultEvent = z
  .object({
    type: z.literal('change.result'),
    id: z.string().min(1),
    outcome: z.enum(['done', 'stale', 'later', 'refused']),
    message: z.string().optional(),
  })
  .strict();
export type ChangeResultEvent = z.infer<typeof ChangeResultEvent>;

/**
 * Live-only incremental text for an in-flight assistant turn (spec/02 — the
 * SDK is driven with `includePartialMessages`, so chat text arrives as a
 * stream of token/chunk deltas before the turn's final `chat.message`).
 *
 * Not persisted: the durable record of the turn is the final `chat.message`
 * (same `seq` as `messageSeq` here), which is what history reads and
 * `patch_history` return. The server holds the reply so far until then and
 * sends it to a surface that starts watching the chat mid-reply. A surface
 * accumulates `delta`s keyed by `messageSeq` to render the reply progressively,
 * then the matching `chat.message` arrives carrying the complete text and
 * supersedes the accumulator. Carries no own `seq` (not a replayable stream
 * event); `messageSeq` is the seq the finalising `chat.message` will use.
 */
export const ChatMessageDeltaEvent = z
  .object({
    type: z.literal('chat.message_delta'),
    chatId: z.string().min(1),
    /** Seq the finalising `chat.message` for this turn will carry. */
    messageSeq: z.number().int().nonnegative(),
    /** Incremental text chunk to append to the accumulator for `messageSeq`. */
    delta: z.string(),
    /**
     * Where `delta` starts in the reply, in UTF-16 code units: the accumulator keeps its first
     * `offset` units and `delta` replaces the rest. The server sends a page that starts watching
     * mid-reply the whole reply so far at offset 0. Absent: append.
     */
    offset: z.number().int().nonnegative().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatMessageDeltaEvent = z.infer<typeof ChatMessageDeltaEvent>;

export const ChatToolCallEvent = z
  .object({
    type: z.literal('chat.tool_call'),
    chatId: z.string().min(1),
    tool: z.string().min(1),
    // Tool args are open-ended JSON. We validate `unknown` and let the recipient
    // (which knows the tool schema) refine.
    args: z.unknown(),
    callId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    // Epoch ms the call actually started: stamped by the host when it fires
    // live, the transcript's own timestamp on replay. A surface times a
    // running call from this, never from when it happened to receive the
    // event. Absent only when a replayed line carries no usable timestamp.
    startedAt: z.number().int().nonnegative().optional(),
    ...nativeRefField,
    ...branchableField,
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatToolCallEvent = z.infer<typeof ChatToolCallEvent>;

export const ChatToolResultEvent = z
  .object({
    type: z.literal('chat.tool_result'),
    chatId: z.string().min(1),
    tool: z.string().min(1),
    callId: z.string().min(1),
    // Most tool results are opaque (a Bash stdout string, an arbitrary JSON
    // blob) with no single shape to constrain — same rationale as
    // `ChatToolCallEvent.args` above, so this validates `unknown` and lets
    // each recipient refine for itself. One shape IS well-known though: the
    // Claude Agent SDK's own `tool_result` content (spec/02) is Anthropic's
    // content-block array — `{ type: 'text', text }` / `{ type: 'image',
    // source: { type: 'base64', media_type, data } }` — verbatim from the
    // model's own conversation, e.g. what `Read` returns for an image file.
    // The host (`chatRunner.ts`, `sdkBackend.ts`, `history.ts`) passes this
    // straight through unmodified rather than flattening it, specifically so
    // a surface (`imageDataUri`, tool-result.ts)
    // can detect an image block and render it as a picture instead of a wall
    // of base64 text. See `ChatToolResultContentBlock` below for that shape —
    // deliberately a plain type, not a schema on this field, so a result that
    // ISN'T structured content (the common case) is never rejected.
    result: z.unknown(),
    isError: z.boolean().optional(),
    seq: z.number().int().nonnegative(),
    ...nativeRefField,
    ...branchableField,
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatToolResultEvent = z.infer<typeof ChatToolResultEvent>;

/**
 * One piece of Claude Code's OWN provider-level context a turn actually
 * received — its own `type: "attachment"` transcript entries (environment,
 * model identity, the day's date, an instruction file that changed, the
 * skill/agent/tool listings, a remaining-token count, ...), as distinct from
 * one of Patch's own hand-injected `<system-reminder>` builders.
 *
 * These recur constantly within a single
 * session — a token-count reminder or a tool-bookkeeping record can fire
 * hundreds of times — so this is NOT "one row per occurrence". `providerType`
 * is the stable dedup key (Claude Code's own `attachment.type`, e.g.
 * `"environment"` / `"total_tokens_reminder"`): a surface keeps ONE row per
 * `providerType` per chat, upserting `label`/`text` to the latest occurrence
 * and counting repeats, rather than accumulating a row per event (spec/02 §
 * Provider-level context).
 */
export const ChatProviderContextEvent = z
  .object({
    type: z.literal('chat.provider_context'),
    chatId: z.string().min(1),
    providerType: z.string().min(1),
    label: z.string().min(1),
    text: z.string().min(1),
    seq: z.number().int().nonnegative(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatProviderContextEvent = z.infer<typeof ChatProviderContextEvent>;

/**
 * A note to the agent (spec/04 § Notes to the agent): something that happened
 * outside the chat's turns — a rewritten task list, a goal set, a hook's advice,
 * an edited document — told to the model as plain text at the front of the next
 * turn. Each is its own entry in the record, ahead of the message it went with,
 * so what the model was sent is exactly what the record shows. `text` is the
 * note's body verbatim; `label` names it ("Goal set", "Hook advice").
 */
export const ChatNoteEvent = z
  .object({
    type: z.literal('chat.note'),
    chatId: z.string().min(1),
    label: z.string().min(1),
    text: z.string().min(1),
    seq: z.number().int().nonnegative(),
    createdAt: z.number().optional(),
    ...nativeRefField,
    ...branchableField,
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatNoteEvent = z.infer<typeof ChatNoteEvent>;

/**
 * What a chat's agent was handed (BUILD-PLAN § 2): the manifest of the pieces Patch built and the
 * provider reported, each graded by how much Patch knows. Written only when the manifest differs
 * from the previous one, so "in force at turn N" is the latest `chat.context` with a `seq` at or
 * below N. Carries no text: items point at the catalogue or at a content hash the host serves.
 */
export const ChatContextEvent = z
  .object({
    type: z.literal('chat.context'),
    chatId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** sha256 of the manifest, so a reader can tell two captures apart without comparing them. */
    hash: z.string().min(1),
    manifest: ContextManifest,
    createdAt: z.number().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatContextEvent = z.infer<typeof ChatContextEvent>;

/**
 * A goal judge ruling's received context: what the judge was asked, announced when it is asked so
 * a goal row can link to it. "In force at a goal row" is the latest ruling with a `seq` at or below
 * the row's. Carries no text: the rendered prompt is a blob the host serves by `promptHash`, the
 * judge's history file is rebuilt from the chat's record up to `history.throughSeq`.
 */
export const ChatJudgeRulingEvent = z
  .object({
    type: z.literal('chat.judge_ruling'),
    chatId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** Unique within the chat. */
    rulingId: z.string().min(1),
    at: z.number().int().nonnegative(),
    model: z.string(),
    strictness: z.string(),
    /** sha256 of the rendered prompt; absent when it could not be kept (`error` says why). */
    promptHash: z.string().min(1).optional(),
    promptBytes: z.number().int().nonnegative(),
    /** The tools the judge had, by name. */
    tools: z.array(z.string()),
    history: z
      .object({ chatId: z.string().min(1), throughSeq: z.number().int().nonnegative() })
      .strict()
      .nullable(),
    error: z.string().min(1).optional(),
    createdAt: z.number().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatJudgeRulingEvent = z.infer<typeof ChatJudgeRulingEvent>;

/**
 * One block of a tool result's structured `content`, when it IS Anthropic's
 * content-block shape (see the comment on `ChatToolResultEvent.result`
 * above). Exported so any consumer that wants to detect an image (`imageDataUri`) narrows against one documented
 * shape instead of re-deriving field names ad hoc. Deliberately loose
 * (`media_type`/`data` as plain `string`, no `.strict()` zod schema) — a real
 * `ImageBlockParam` may carry additional fields (e.g. `cache_control`) that
 * must NOT stop it from being recognised as an image.
 */
export type ChatToolResultContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'image'; source: BlobImageSource };

/**
 * An image block whose bytes live in the blob store instead of inline base64
 * (spec/04 § History — blobs). The host swaps every `base64` source for one
 * of these when it logs a tool result, and replay never sends anything else:
 * 1,507 inline images across the user's logs account for 317 MB of base64, which is
 * most of what made opening a long chat slow.
 *
 * The surface renders `<img src="/api/chats/:chatId/blob/:$blob">`, so the
 * browser streams and caches the picture on its own schedule instead of the
 * transcript carrying it. `width`/`height` are the real pixel size read out of
 * the image header, so the box is reserved at the correct aspect ratio before
 * a single byte arrives and nothing below it moves when it lands.
 */
export type BlobImageSource = {
  type: 'blob';
  $blob: string;
  media_type: string;
  bytes: number;
  width?: number;
  height?: number;
};

// ---------------------------------------------------------------------------
// Artifacts (spec/14 § Artifacts) — Patch's own version of the Artifact tool.
//
// The agent calls `patch_artifact({ path, title? })`; the host reads the HTML
// file, ships it to the server (`patch.artifact.publish_request` →
// `patch.artifact.publish_response`), and then stamps this SLIM event into the
// chat's stream. The event never carries the page body — surfaces fetch the
// published URL — so replay stays cheap.
/** The tab a `chat.artifact` card opens; the same shape as the web's tab refs. */
export const ArtifactTabRef = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('artifact'),
    chatId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
  z.object({ kind: z.literal('pad'), padId: z.string().min(1) }),
  z.object({ kind: z.literal('view'), chatId: z.string().min(1), viewId: z.string().min(1) }),
]);
export type ArtifactTabRef = z.infer<typeof ArtifactTabRef>;

export const ChatArtifactEvent = z
  .object({
    type: z.literal('chat.artifact'),
    chatId: z.string().min(1),
    /** Stable per (chat, source path): republishing the same file updates it. */
    artifactId: z.string().min(1),
    title: z.string().min(1),
    /** Server path the page is served from (`/api/chats/:id/artifact/:aid`). */
    url: z.string().min(1),
    /** Source file (chat-folder-relative) the artifact was published from. */
    path: z.string().min(1),
    /** The tab the card opens. */
    ref: ArtifactTabRef,
    updatedAt: z.number().int().nonnegative(),
    seq: z.number().int().nonnegative(),
    ...nativeRefField,
    ...branchableField,
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatArtifactEvent = z.infer<typeof ChatArtifactEvent>;

// ---------------------------------------------------------------------------
// Tool-run summaries (spec/14 § Main chat panel — "Tool runs collapse to one
// row"). When a run of more than one groupable tool call closes, the host asks
// a small model what the run accomplished and stamps the answer here, keyed by
// the run's call ids. It is NOT a transcript row: surfaces hang it on the
// collapsed run whose calls it names. `summary` is null exactly when generation
// failed, and `error` then says why — a run is never silently left unlabelled.
export const ChatToolRunSummaryEvent = z
  .object({
    type: z.literal('chat.tool_run_summary'),
    chatId: z.string().min(1),
    /** The run's tool-call ids, in order. */
    callIds: z.array(z.string().min(1)).min(1),
    summary: z.string().min(1).nullable(),
    error: z.string().min(1).optional(),
    /** The run is still open: `summary` narrates it as it happens ("Looking at the picture…"). */
    live: z.literal(true).optional(),
    seq: z.number().int().nonnegative(),
    ...recordBranchField,
    ...forSurfaceIdField,
  })
  .strict();
export type ChatToolRunSummaryEvent = z.infer<typeof ChatToolRunSummaryEvent>;

// ---------------------------------------------------------------------------
// Voice hand-offs (spec/07 § The voice agent and the chat's agent, spec/14 §
// Main chat panel — Hand-off rows). Each time a hand-off's state changes the
// host records where it stands. It is NOT a transcript row: surfaces hang the
// latest one for a `handoffId` on the hand-off's own message (`rowSeq`), and
// draw the messages named in `answerSeqs` inside that row rather than again in
// the transcript.
export const VoiceHandoffState = z.enum(['waiting', 'working', 'answered', 'failed']);
export type VoiceHandoffState = z.infer<typeof VoiceHandoffState>;

export const ChatVoiceHandoffEvent = z
  .object({
    type: z.literal('chat.voice_handoff'),
    chatId: z.string().min(1),
    handoffId: z.string().min(1),
    /** The hand-off's own message: where it was made, and where its row is drawn. */
    rowSeq: z.number().int().nonnegative(),
    /** What the voice agent asked, as sent. */
    request: z.string(),
    /** `waiting` for the chat's agent, `working` once it has the request, then `answered` or `failed`. */
    state: VoiceHandoffState,
    sentAt: z.number().int().nonnegative(),
    /** When the chat's agent took the request. */
    startedAt: z.number().int().nonnegative().optional(),
    /** When it was answered or failed. */
    endedAt: z.number().int().nonnegative().optional(),
    /** The chat's agent's answer, as the voice agent was given it. */
    answer: z.string().optional(),
    /** The chat's agent's messages that make up `answer`. */
    answerSeqs: z.array(z.number().int().nonnegative()).optional(),
    /** Why it failed. */
    error: z.string().min(1).optional(),
    /** Who sent it, when not this chat's own voice agent (another chat's voice, the Manager's). */
    from: z.string().min(1).optional(),
    seq: z.number().int().nonnegative(),
    ...recordBranchField,
  })
  .strict();
export type ChatVoiceHandoffEvent = z.infer<typeof ChatVoiceHandoffEvent>;

export const ChatPermissionRequestEvent = z
  .object({
    type: z.literal('chat.permission_request'),
    chatId: z.string().min(1),
    requestId: z.string().min(1),
    request: z
      .object({
        tool: z.string().min(1),
        args: z.unknown(),
        description: z.string().optional(),
        /** `description` is the agent's own words, not a fact about the action. */
        agentWords: z.literal(true).optional(),
        /** `args.changes` is the change to files the agent's program reported, and not an argument that looks like one. */
        fileChanges: z.literal(true).optional(),
        /**
         * Group 19: when the agent invokes a file-edit tool (Edit, Write,
         * NotebookEdit) the host attaches the unified diff text the user
         * is being asked to approve. Surfaces with a Monaco editor render
         * this diff in their right-rail and let the user tweak it before
         * approving. `null` (or omitted) means the surface should fall
         * back to rendering a plain args summary.
         */
        proposedDiff: z.string().nullable().optional(),
        /** A sensitive action (spec/10 § Callers): the card to show, in place of the tool's own arguments. `tool` carries its title. */
        sensitive: SensitiveCard.optional(),
        /** A request for agent access (spec/10 § Asking a person): the card to show. An app below protocol 36 is sent `sensitive` instead, made from it. */
        access: AccessCard.optional(),
        /** The wider levels it can be allowed at. Whoever decides the request lists them; a surface offers what it is given. */
        levels: z.array(LevelOffer).optional(),
      })
      .strict(),
    seq: z.number().int().nonnegative(),
    /**
     * When the host will resolve this request itself if nobody has answered
     * (spec/02 § Questions are not approvals). ABSENT means the request does
     * not expire — a host with question expiry turned off, or a host older
     * than this field.
     *
     * `at` is an absolute instant, not a duration: the host re-emits a
     * still-pending request verbatim to a surface that connects after it was
     * asked (spec/12 § replay), and a duration measured from whenever the
     * frame happened to arrive would restart the countdown on every
     * reconnect.
     *
     * `windowMs` is the whole window the request was given. ONE OBJECT rather
     * than two sibling fields because neither half is any use alone: a
     * countdown that depletes needs both where it ends and how far it has to
     * fall, and a surface holding only the deadline would have to invent the
     * start — drawing a full ring for a question that is already most of the
     * way gone.
     */
    expiry: z
      .object({
        at: z.number().int().positive(),
        windowMs: z.number().int().positive(),
        /** The user is in the chat: the clock is held at a full window, `at` is not a deadline. */
        paused: z.boolean().optional(),
      })
      .strict()
      .optional(),
    /**
     * Which branch this request belongs to (spec/04 § Branching — "permission
     * … address a branch, not only the chat"). Absent means the chat's active
     * branch, as on the common single-track chat.
     */
    branchId: z.string().min(1).optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatPermissionRequestEvent = z.infer<typeof ChatPermissionRequestEvent>;

/**
 * A still-outstanding question's deadline moved (`02-host.md` § Questions
 * are not approvals): a surface's `chat.focus_change` named this chat, or
 * named something else after previously naming it, and the host gave the
 * question a fresh full window either way. `requestId` ties it to the
 * `chat.permission_request` it updates; `expiry` is the same `{at,
 * windowMs}` shape, always present — there is nothing to reset on a request
 * that carries no deadline at all.
 */
export const ChatPermissionExpiryUpdateEvent = z
  .object({
    type: z.literal('chat.permission_expiry_update'),
    chatId: z.string().min(1),
    requestId: z.string().min(1),
    expiry: z
      .object({
        at: z.number().int().positive(),
        windowMs: z.number().int().positive(),
        /** The user is in the chat: the clock is held at a full window, `at` is not a deadline. */
        paused: z.boolean().optional(),
      })
      .strict(),
    seq: z.number().int().nonnegative(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatPermissionExpiryUpdateEvent = z.infer<typeof ChatPermissionExpiryUpdateEvent>;

/** One reading of a chat's context window (spec/14 § Composer — context ring). */
export const ChatContextUsage = z
  .object({
    usedTokens: z.number().int().nonnegative(),
    /** Absent until a turn's result has named the model's window. */
    windowTokens: z.number().int().positive().optional(),
    /** ms-epoch the reading was taken. */
    at: z.number().int(),
  })
  .strict();
export type ChatContextUsage = z.infer<typeof ChatContextUsage>;

/**
 * How a backend picks which of the shared accounts a turn starts on (spec/10 §
 * Backend credentials — account strategy). Whatever the strategy, a key known
 * to be out of credit is skipped, and a chat's preferred account only changes
 * where the walk starts.
 */
export const AccountStrategy = z.enum(['priority', 'round-robin', 'soonest-reset', 'least-used']);
export type AccountStrategy = z.infer<typeof AccountStrategy>;

/** What releases a turn parked on a limit (spec/12 § A usage or rate limit). */
export const LimitNext = z.enum(['resume_at_reset', 'other_account', 'switch_provider', 'ask']);
export type LimitNext = z.infer<typeof LimitNext>;

/**
 * The limit a turn met, in figures rather than the provider's prose (spec/12 § A
 * usage or rate limit). "You've hit your monthly spend limit" is what Claude Code
 * says when the overage pool refuses, which happens when the 5-hour window is
 * spent and extra usage is off: nobody overspent anything. So the pool, account
 * and reset are carried as fields, and the sentence is kept only for details.
 * Kept on the owed turn, so a restart reports the same limit.
 */
export const TurnLimit = z
  .object({
    /** The account the turn ran on. */
    accountId: z.string().min(1).optional(),
    /** Its label, so a surface need not resolve the id against the host report. */
    accountLabel: z.string().min(1).optional(),
    /** The pool that ran out: `session` (5-hour) or `week` (7-day); never `overage`, which only covers for them. `unknown` when nothing structured said. */
    scope: z.string().min(1),
    /** 0–1 for the refusing window, when known. */
    utilization: z.number().min(0).max(1).optional(),
    /** ms-epoch the provider stated the limit lifts. Absent when nothing stated one. */
    resetsAt: z.number().int().optional(),
    /** Extra usage could not cover the spent pool: a hard stop that does not reset on its own. */
    overageBlocked: z.boolean().optional(),
    /** The provider's reason code for that, e.g. `org_level_disabled_until`. */
    overageReason: z.string().min(1).optional(),
    /** How the host routes accounts and how many are out, so "everything exhausted" is said, not inferred. */
    routing: z
      .object({
        strategy: AccountStrategy,
        /** Accounts the host holds for this backend. */
        accounts: z.number().int().nonnegative(),
        /** How many of them are recorded out of credit right now. */
        exhausted: z.number().int().nonnegative(),
        /** The soonest stated return of an exhausted account, ms-epoch. */
        nextResetsAt: z.number().int().optional(),
        /** That account's label. */
        nextLabel: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    /** The provider's own words, kept for Details and never the headline. */
    message: z.string(),
  })
  .strict();
export type TurnLimit = z.infer<typeof TurnLimit>;

/** The limit holding a chat's owed turn, with what happens next: the host's `owed` fact and `chatStatus.limit`. */
export const OwedLimit = TurnLimit.extend({
  /** What releases it. */
  next: LimitNext,
  /** ms-epoch the host will try again by itself; absent when it waits for the user. */
  resumeAt: z.number().int().optional(),
  /** Credit has been seen again since the turn stopped for credit: the surface offers Continue. */
  creditReturned: z.boolean().optional(),
}).strict();
export type OwedLimit = z.infer<typeof OwedLimit>;

/** The statuses a chat can have (spec/12 § Chat status). */
export const CHAT_STATUS_STATES = [
  'idle',
  'running',
  'waiting_for_user',
  'queued_offline',
  'host_restarting',
  'host_offline',
  'paused',
  'waiting_for_sign_in',
  'failed',
] as const;
export type ChatStatusState = (typeof CHAT_STATUS_STATES)[number];

const chatStatusFields = {
  state: z.string().min(1),
  /** ms-epoch the chat entered this state. */
  since: z.number().int().nonnegative(),
  /** The turn running now, while one is: what a Stop names, so a late one cannot end a later turn. */
  turnId: z.string().min(1).optional(),
  /** Why: the limit's scope, the failure's code, `session_gone`. */
  reason: z.string().min(1).optional(),
  /**
   * The provider's or host's own words, for Details. While `waiting_for_user`
   * on a browser hand-off it is the short line saying what the hand-off is
   * (a permission or question states none).
   */
  message: z.string().optional(),
  /** ms-epoch a pause lifts, when stated. */
  resetsAt: z.number().int().optional(),
  /** The account a pause or sign-in is about. */
  accountId: z.string().min(1).optional(),
  /** On a status that comes from a limit: the limit, as the host reports it. */
  limit: OwedLimit.optional(),
  /**
   * How the chat's last turn ended, as the host stated it (`TurnEndCause`),
   * kept until the next turn ends: a surface reads "stopped", "cut off by a
   * newer message" or "failed" from here, at any time, not from the status
   * it happens to see when `chat.stopped` arrives. Absent before any turn
   * ended, or from a host that states none.
   */
  lastEnd: z
    .object({ turnId: z.string().min(1), cause: TurnEndCause, stoppedBy: StoppedBy.optional() })
    .strict()
    .optional(),
  /**
   * What the turn is parked on while the chat is `waiting_for_user`:
   * an approval, a question or a browser hand-off. `reason` keeps its older
   * `permission`/`question` reading for surfaces that do not read this.
   */
  waitingOn: z.enum(['permission', 'question', 'handoff']).optional(),
  /**
   * With `waitingOn`: what a person's message does to it. `answers` a
   * question, `cancels` a hand-off; absent for an approval, which only its own
   * control settles (a message then waits in the queue).
   */
  messageEffect: z.enum(['answers', 'cancels']).optional(),
};

/**
 * A chat's status as the server derives it (spec/12 § Chat status). `state` is
 * open on the wire: a reader shows a value it does not know as an unknown
 * status of its own, never as a neighbour. A chat whose host is away says how,
 * since when and whose host it is, all together, on every state it reads.
 */
export const ChatStatusInfo = z.union([
  z
    .object({
      ...chatStatusFields,
      away: z.enum(['restarting', 'offline']),
      awaySince: z.number().int().nonnegative(),
      hostName: z.string().min(1),
    })
    .strict(),
  z
    .object({
      ...chatStatusFields,
      away: z.undefined().optional(),
      awaySince: z.undefined().optional(),
      hostName: z.undefined().optional(),
    })
    .strict(),
]);
export type ChatStatusInfo = z.infer<typeof ChatStatusInfo>;

/**
 * What a host holds for one chat that decides its status (spec/12 § Chat
 * status): the one owner of these facts, stated whole every time. The server
 * replaces its copy, never adds changes up.
 */
export const HostChatFacts = z
  .object({
    chatId: z.string().min(1),
    /** Turns running, one per branch that has one. */
    turns: z.array(z.object({ turnId: z.string().min(1), branchId: z.string().min(1) }).strict()),
    /**
     * What the running turn is parked on: approvals, questions and browser
     * hand-offs. `question` marks the question tool (kept for hosts that state
     * no `kind`). `message` is set when a person's message settles it: it
     * `answers` a question or `cancels` a hand-off; absent when only its own
     * control does. A host that states no `message` is read by `question` alone.
     */
    requests: z.array(
      z
        .object({
          id: z.string().min(1),
          question: z.boolean(),
          kind: z.enum(['permission', 'question', 'handoff']).optional(),
          message: z.enum(['answers', 'cancels']).optional(),
          /** A short, user-facing line for what it is (a hand-off's reason); the status carries it as `message`. */
          label: z.string().min(1).optional(),
        })
        .strict(),
    ),
    /** How the last turn ended: the cause the host stated. Absent from a host that does not state one; null before any turn ended. */
    lastEnd: z
      .object({ turnId: z.string().min(1), cause: TurnEndCause, stoppedBy: StoppedBy.optional() })
      .strict()
      .nullable()
      .optional(),
    /** Turns the host has accepted and is about to start, or holds to run next. */
    pending: z.number().int().nonnegative(),
    /** The limit a turn owed on it met; null when no turn is owed. */
    owed: OwedLimit.nullable(),
    /** A turn owed on it waits for its provider to be reachable again. Absent: it does not. */
    waitingForConnection: z.boolean().optional(),
    /**
     * A turn owed on it is waiting to be tried again after a failure that passes: the provider erroring
     * (`outage`), the provider not answering while the host's server link is up (an `outage` marked `unreachable`, naming `provider`) or a
     * failure nothing named (`broken`, `attempt` of `of`), and when it goes again. Null when none is.
     */
    retrying: z
      .object({
        retryAt: z.number().int().optional(),
        cause: z.enum(['outage', 'broken']).optional(),
        unreachable: z.boolean().optional(),
        provider: z.string().min(1).optional(),
        attempt: z.number().int().positive().optional(),
        of: z.number().int().positive().optional(),
      })
      .strict()
      .nullable(),
    /** The agent declared it is blocked on the user. */
    declaredQuestion: z.boolean(),
    /** When the oldest tool call still running began; null when none is. */
    toolSince: z.number().int().nonnegative().nullable(),
    /** The last turn failed, and why. */
    failed: z
      .object({ code: z.string().min(1), message: z.string() })
      .strict()
      .nullable(),
    /** The account the chat's latest turn ran on. */
    accountId: z.string().min(1).nullable(),
  })
  .strict();
export type HostChatFacts = z.infer<typeof HostChatFacts>;

/**
 * Host → server. The status facts of the chats named, each whole. With
 * `complete`, these are every chat the host holds work for and any chat of the
 * host left out is at rest: sent on attach, so nothing the server held from
 * before survives it.
 */
export const HostChatFactsEvent = z
  .object({
    type: z.literal('host.chat_facts'),
    hostId: z.string().min(1),
    chats: z.array(HostChatFacts),
    complete: z.boolean().optional(),
  })
  .strict();
export type HostChatFactsEvent = z.infer<typeof HostChatFactsEvent>;

export const ChatStateEvent = z
  .object({
    type: z.literal('chat.state'),
    subagentOf: subagentOfField,
    /**
     * The account this chat's current — or most recent — turn ran on (spec/10 §
     * Backend credentials — which account a turn ran on). Absent before the
     * chat has run a turn on this host, and on a backend with no accounts.
     */
    account: z
      .object({ id: z.string().min(1), label: z.string().min(1) })
      .strict()
      .optional(),
    /**
     * The shared account this chat's turns START on (spec/10 § Backend
     * credentials — preferred account); `null` is "by strategy". ABSENT means
     * unchanged — a host too old to know the field never sends it.
     */
    preferredAccountId: z.string().min(1).nullable().optional(),
    chatId: z.string().min(1),
    /**
     * A special thread's current provider session (spec/06 § Session rotation):
     * how many messages it has seen and when it started. `null` before its
     * first session; absent on ordinary chats.
     */
    session: z
      .object({
        messages: z.number().int().nonnegative(),
        startedAt: z.number().int().nonnegative(),
      })
      .strict()
      .nullable()
      .optional(),
    /**
     * The highest seq this host's own log of the chat has recorded. Absent
     * when the frame does not say.
     */
    lastSeq: z.number().int().nonnegative().optional(),
    /**
     * One-line snippet of the chat's most recent user or assistant message.
     * Lets a surface that is not subscribed to the chat (the phone's chat list)
     * show what was said last, and how far `lastSeq` reaches, without a live
     * stream. Distinct from `preview`, which is the FIRST prompt and names the
     * row. `null` when the chat has no message yet; absent when the
     * frame does not say.
     */
    lastMessagePreview: z.string().nullable().optional(),
    /**
     * The seq of the chat's latest agent message (the one `lastMessagePreview`
     * quotes). A surface marks a chat unread from this, not from `lastSeq`,
     * which moves for every record the log gains. Absent when the
     * frame does not say.
     */
    lastMessageSeq: z.number().int().nonnegative().optional(),
    /**
     * The highest agent-message seq the account has read in this chat (spec/05
     * § Chat status); `-1` when none. The SERVER sets it, never a host, and every
     * `chat.state` it sends carries the current value. ABSENT means unchanged: a
     * surface keeps the value it holds. It may fall (mark unread, a notification), so a
     * surface takes it as sent and never keeps the larger of two.
     */
    readSeq: z.number().int().min(-1).optional(),
    /**
     * The host this chat is pinned to (spec/03 § Host events). `chat.spawned`
     * establishes it for the chat's life; carrying it here too means a surface
     * that groups its sidebar by host never has to hold a chatId → host
     * map of its own, and the server's mirror never has to guess when a
     * `chat.state` is the first thing it hears about a chat.
     */
    ...hostIdOptionalField,
    lastUpdated: z.number().int(),
    /**
     * ms epoch the chat last really did something (a message, a turn, an event). Unlike
     * `lastUpdated`, which also moves when hide or snooze change where the chat is listed, it is the
     * time a row shows. Absent: a surface keeps what it knew.
     */
    lastActivityAt: z.number().int().optional(),
    /**
     * ms epoch of the user's own last activity on this chat (spec/14 §
     * Sidebar ordering): when they last sent a message, or chat creation if
     * they never have. Drives sidebar ordering instead of `lastUpdated` — an
     * agent reply, a status change, a job tick or a finished turn bumps
     * `lastUpdated` but never this, so none of them moves the chat's row.
     * Absent: a surface keeps whatever it last knew.
     */
    lastUserActivity: z.number().int().optional(),
    /**
     * ms epoch the chat was created. Drives the sidebar's Created sort. Absent:
     * a surface keeps what it knew.
     */
    createdAt: z.number().int().nonnegative().optional(),
    /**
     * spec/04 § Provider switches, § Moving to another host — the chat this
     * one continues (a provider switch or a move started it as a new chat
     * linked to the old one), and the chat that continues this one. Both are
     * recorded by the server when the linked chat is spawned and stamped on
     * every `chat.state` it sends; a host never sets them. Surfaces show the
     * two as one thread: one list row (the newest chat) and a divider where
     * one hands on to the other.
     */
    continuedFrom: z.string().min(1).optional(),
    continuedIn: z.string().min(1).optional(),
    /**
     * Server-owned (spec/04 § Chat model): when the server saw the chat become
     * archived or deleted, and how many user and assistant messages its record
     * holds. A host never sets them; absent means the server did not see it
     * happen, or has no record.
     */
    archivedAt: z.number().int().nonnegative().optional(),
    deletedAt: z.number().int().nonnegative().optional(),
    messageCount: z.number().int().nonnegative().optional(),
    /**
     * The EFFECTIVE permission mode the NEXT turn will use — already resolved
     * by the host through chat override → host default → `auto`
     * (spec/02 § Permission mode). A surface renders this value directly; it
     * does not re-derive it, because it does not know the host's default and
     * would have to guess.
     */
    permissionMode: PermissionMode,
    /**
     * The model the chat's NEXT turn will run on (spec/04 § Model). Carried on
     * every state emit, not only on the one that changed it, so a surface that
     * joins late or reconnects converges on the truth without asking.
     *
     * This is what makes a model change reach the OTHER surfaces holding the
     * chat — two windows on one chat must not disagree about what it is running
     * on — and it doubles as the host's acknowledgement of a
     * `chat.model_request`.
     *
     * Optional: a host with no model catalogue has no model to report for the
     * chat. That is no reason to invent one, so absent means "unchanged, and
     * don't guess".
     */
    model: z.string().min(1).optional(),
    /**
     * The thinking-effort level the chat's NEXT turn will run at (spec/04 §
     * Effort), Claude backend only. Carried on every state emit for the same
     * reason `model` is — a surface that joins late or reconnects converges on
     * it, and it doubles as the acknowledgement of a `chat.effort_request`.
     *
     * Three-valued like `model`/`permissionMode` are two-valued, but with an
     * extra layer: absent means "unchanged, don't guess" (a backend with
     * nothing to report); `null` means the chat
     * genuinely has no override set and runs at the model's own default; a
     * level means that override is in force.
     */
    effort: EffortLevel.nullable().optional(),
    /**
     * Who started the turn this state belongs to (spec/09 § Whose turn it was).
     * The server reads it on the running → idle edge to decide whether the turn
     * settling is worth a chat-completion notification: a `host` turn — a
     * self-wake tick, a todo auto-advance, an agent's `send_to` — is silent.
     *
     * Optional, and absent means `user`.
     */
    turnOrigin: TurnOrigin.optional(),
    /**
     * The turn this state belongs to was STOPPED by the user rather than
     * allowed to finish (spec/09 § A turn the user stopped). Stamped when the
     * stop aborts the turn and cleared as the next turn goes `running`, so it
     * describes one turn and never silences the chat beyond it.
     *
     * The server reads it on the running → idle edge to withhold the
     * chat-completion notification and the Manager's finished-its-turn watch
     * edge. It has to ride on this frame rather than being inferred from
     * `chat.stopped`, because the two are emitted by independent awaiters of
     * the aborted run and their order differs by case: a bare stop settles
     * `idle` BEFORE the stop is announced, while a stop with turns queued
     * behind it announces the stop first and does not settle at all until the
     * drain reaches its true end (spec/04 § Message queueing).
     *
     * Optional, and absent means "not stopped".
     */
    stoppedBy: StoppedBy.optional(),
    /**
     * How many of this chat's running items (agents, watches, stray processes)
     * are live, and how many of those are agents. The same list `chat.running`
     * carries whole, reduced to the numbers an unwatched chat's sidebar row
     * needs. Optional, and absence is not zero: `0` is the positive claim that
     * nothing is running, so a surface shows no background state at all for a
     * host that never sent the field.
     */
    backgroundTasks: z.number().int().nonnegative().optional(),
    runningAgents: z.number().int().nonnegative().optional(),
    /** The screen session this chat has on its host's computer; `null` when it has none, absent when the host is too old to say. */
    screen: ScreenSessionView.nullable().optional(),
    /**
     * How full the chat's context window is (spec/14 § Composer — context
     * ring): the tokens the model read on the chat's latest request, against
     * the window its model has. `null` when nothing has been measured — a chat
     * that has run no Claude turn, or a Codex chat — and ABSENT when the
     * frame does not say. Neither is zero, so a surface draws no ring for
     * either.
     */
    context: ChatContextUsage.nullable().optional(),
    /** Pinned in the sidebar (spec/04 ## Pinning). Optional for back-compat. */
    pinned: z.boolean().optional(),
    /**
     * A special thread (Manager) turned off (spec/06 §
     * Disabled). Distinct from `disabledTools`, which is a per-chat tool
     * allowlist toggle unrelated to this. Only meaningful for the three
     * special threads — archive/snooze/delete are what regular chats use
     * instead, and are refused for special threads. Optional and absent means
     * not disabled.
     */
    disabled: z.boolean().optional(),
    /** Lifecycle status: active or archived (spec/04 ## Chat model). */
    status: ChatStatus.optional(),
    /** Sidebar label override (spec/04). */
    name: z.string().nullable().optional(),
    /**
     * One-line snippet of the chat's first user message (G2-d4). Lets the
     * sidebar — especially the archived list, whose rows are never opened so
     * carry no live timeline — give every otherwise-unnamed row an
     * individually distinguishing label even when several chats share a
     * folder basename. `null` until the first user turn lands.
     */
    preview: z.string().nullable().optional(),
    /**
     * The chat's goals (spec/04 § Goals): the ordered set, the judge's marks and
     * where it has got to. `null` when none is set, including after a clear.
     */
    goalSet: GoalSetView.nullable().optional(),
    /**
     * The chat's reminder (patch/todo.md — Reminders). A configurable reminder to
     * do / not do something, set from any surface's composer via `/remind <text>`
     * and shown at the top of the chat as a banner so the user can always see it.
     * `null` when no reminder is set; absent means unchanged.
     */
    reminder: z.string().nullable().optional(),
    /**
     * How often the reminder is re-injected into the agent's turn (spec/04
     * § Reminders). `null`/absent = banner only, never injected.
     */
    reminderEvery: ReminderEvery.nullable().optional(),
    /**
     * Auto-generated one-line "current status" summary of the thread and any
     * action it needs from the user (patch/todo.md § Features to add — "Current
     * status"). Regenerated after each turn settles; shown nested under the chat
     * row. `null` until the first summary lands; optional for back-compat.
     */
    statusSummary: z.string().nullable().optional(),
    /**
     * The CLOSING TEXT of the turn this state belongs to — the last thing the
     * agent itself said before the chat settled, trimmed and cut to a length a
     * notification can carry (`09-notifications.md` § What the message says).
     *
     * Distinct from `statusSummary` in both authorship and timing, which is why
     * it is its own field rather than an early write to that one. `statusSummary`
     * is a MODEL'S reading of the settled thread, produced by a separate call
     * that lands on a LATER `chat.state` than the settling one — so the server's
     * chat-completion doorbell, which fires on the running → idle edge, usually
     * saw no summary at all and fell back to naming the chat after its FIRST
     * message. This is the agent's own words, already in the host's hand when
     * the turn settles, so it rides on the settling frame itself.
     *
     * Describes ONE settled turn: cleared as the next turn goes `running`, like
     * `stoppedBy`, so a settling frame never quotes the previous turn.
     *
     * Optional, and absent means "this frame offers no closing text". `null` says the same thing for a different reason: the
     * turn really did end with nothing said (it finished on a tool call), and
     * the host will not invent a line to cover it. A reader treats the two
     * identically — there is no closing text here, fall through to whatever it
     * would have used before.
     */
    turnSummary: z.string().nullable().optional(),
    /**
     * The turn this state belongs to was said to the user in a call
     * (`09-notifications.md` § Said in a call): a direct call open on the chat
     * read its reply, or the host pushed its reply, hand-off answer or failure
     * into a voice agent call on it. The chat-completion doorbell stays quiet
     * for it, because the user already heard it. Set by the host as the turn
     * ends and cleared as the next goes `running`, like `turnSummary`.
     *
     * Optional; absent means not said in a call.
     */
    turnSpokenInCall: z.boolean().optional(),
    /**
     * What this chat is to the user: blocked on them (`question`), worth their
     * attention though not blocking (`report`), or finished with nothing
     * outstanding (`complete`). Drives whether the row appears at all and how it
     * reads. `null` when nothing has been generated or declared; optional for
     * back-compat.
     *
     * A `question` or `report` set by the agent's own tool call is DECLARED and
     * outlives further machine turns — see `chatRunner.declareStatus`. Only a
     * user turn clears it, because only a user turn is evidence the user saw it.
     */
    statusKind: StatusKind.nullable().optional(),
    /**
     * Whether `statusKind` is DECLARED (the agent called `patch_ask_human` /
     * `patch_report` itself) rather than a generated one-shot's guess at
     * whether the thread reads as a question. `report` is only ever declared —
     * the generator's KIND_MAP never produces it — but its generated `question`
     * guesses are frequent false positives (a reply that merely contains a `?`),
     * so a reader gating the `permission` badge on `statusKind === 'question'`
     * alone freezes those chats indigo forever, since only a user turn (not
     * reading) clears the field. `true` for a declared status, `false`/`null`
     * for a generated one or when nothing has landed; optional for back-compat.
     */
    statusDeclared: z.boolean().nullable().optional(),
    /**
     * What a declared `question` or `report` asks of the user, one line each;
     * `statusSummary` stays the headline. Empty or absent when it lists nothing.
     */
    statusItems: z.array(z.string()).optional(),
    /**
     * The chat's todo list (patch/todo.md § Features to add — "todo list"),
     * mirrored from the agent's native TodoWrite so surfaces can show what it is
     * working through. In-memory only (reflects the latest turn); absent ⇒
     * unchanged.
     */
    todos: z.array(TodoItem).optional(),
    /**
     * The chat's open decision cards (spec/09 § `patch_decide`), oldest first.
     * Absent ⇒ unchanged; `[]` ⇒ none open.
     */
    decisions: z.array(DecisionView).optional(),
    /**
     * The chat's pending self-wake (`02-host.md` § Self-wake), or `null` when
     * nothing is armed. Read from the chat's `wake.json` on every state emit, so
     * it stays correct across restarts; re-emitted the moment a wake is
     * scheduled, replaced, cancelled or fires. Surfaces show it as a bar above
     * the chat with a countdown + the wake message. Absent ⇒ unchanged.
     */
    pendingWake: PendingWake.nullable().optional(),
    /**
     * ms epoch the chat is snoozed until (spec/04 § Snooze), or `null` when it
     * is not snoozed. A chat counts as snoozed while `snoozedUntil > now`, so a
     * lapsed value needs no event to come back. ABSENT ⇒ unchanged, `null` ⇒ cleared.
     */
    snoozedUntil: z.number().int().nullable().optional(),
    /**
     * What each snooze of this chat was and what happened in it (spec/04 §
     * Snooze), oldest first, the last being the current or most recent. Drives
     * the Back state and the transcript divider. ABSENT ⇒ unchanged.
     */
    snoozeRecords: z.array(SnoozeRecord).optional(),
    /** Sent by hosts from before snooze became a timer only; read by no one. */
    snoozeShown: z.boolean().optional(),
    /**
     * How far this host had applied the server's inbox (spec/01 § Host inbox) when it made this frame: the
     * inbox's epoch and the highest position applied. The server applies this frame's archive, pin, snooze and
     * hide only once that position covers the person's change it holds for the chat. ABSENT ⇒ nothing applied.
     */
    inboxApplied: z
      .object({ epoch: z.string().min(1), through: z.number().int() })
      .strict()
      .optional(),
    /**
     * ms epoch the chat's current run began, or `null` when it is not running.
     * Shown as the elapsed time in the snooze sheet. ABSENT ⇒ unchanged.
     */
    runningSince: z.number().int().nullable().optional(),
    /**
     * Running out of the active list (spec/04 § Hidden) — a job's background
     * run, drawn only in the sidebar's Hidden section. Separate from `status`:
     * a hidden chat is `active`, and an archived one is never hidden. ABSENT ⇒ unchanged.
     */
    hidden: z.boolean().optional(),
    /** Folder the chat is pinned to. */
    folder: z.string().min(1).optional(),
    /**
     * The chat's folder is there and not trusted, so it runs without the
     * folder's own settings, hooks, skills and instructions (spec/04 § Folder
     * trust). ABSENT ⇒ unchanged; a host older than folder trust never sends it.
     */
    folderUntrusted: z.boolean().optional(),
    /**
     * Untrusting would leave the chat's folder untrusted: false while a folder
     * above it or its repository grants the trust. ABSENT ⇒ unchanged; a host
     * that cannot untrust never sends it.
     */
    folderCanUntrust: z.boolean().optional(),
    /**
     * The tools switched off for the chat, as its host keeps them; empty is none.
     * ABSENT ⇒ unchanged; a host below protocol 24 never sends it.
     */
    disabledTools: z.array(z.string().min(1)).optional(),
    /**
     * ms epoch when the chat was last pinned. Drives sidebar ordering
     * (spec/04: most-recent-pinned at top). `null` for non-pinned chats;
     * absent ⇒ unchanged.
     */
    pinnedAt: z.number().int().nullable().optional(),
    /**
     * The chat's status, derived by the server alone and added to every
     * `chat.state` it sends surfaces (spec/12 § Chat status). A host never
     * sends it.
     */
    chatStatus: ChatStatusInfo.optional(),
    /** Position in the account feed (spec/03 § Account feed); set by the server. */
    feedPos: z.number().int().nonnegative().optional(),
    /**
     * ms-epoch since when this chat's turn has been held because its host is
     * in a dark wake (a Mac with its lid shut, waking briefly for maintenance).
     * The turn runs as soon as the host is fully awake; `null` when nothing
     * is held. Absent ⇒ unchanged.
     */
    waitingForWakeSince: z.number().int().nullable().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatStateEvent = z.infer<typeof ChatStateEvent>;

export const ChatStoppedEvent = z
  .object({
    type: z.literal('chat.stopped'),
    chatId: z.string().min(1),
    reason: z.string(),
    /** The turn that ended and why; absent from a host that does not state them. */
    turnId: z.string().min(1).optional(),
    cause: TurnEndCause.optional(),
    /** With `cause: 'stopped'`: who stopped it. */
    stoppedBy: StoppedBy.optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatStoppedEvent = z.infer<typeof ChatStoppedEvent>;

/**
 * One thing running (or recently ended) in a chat (spec/02 § Running work).
 * `id` is stable for the item's life: an agent's own chat id, a watch's task
 * id, a process's `pid:startTicks`. An item is ended when its `status` is
 * `done`, `failed` or `stopped`, and then carries `endedAt`.
 */
const RunningItemBase = {
  id: z.string().min(1),
  label: z.string(),
  status: z.enum(['running', 'awaiting-permission', 'paused', 'done', 'failed', 'stopped']),
  /** Epoch ms the item (an agent: its current run) began. */
  startedAt: z.number().int().nonnegative(),
  /** Epoch ms it last produced anything; absent where the host cannot tell. */
  lastActivityAt: z.number().int().nonnegative().optional(),
  /** One line of what it is doing: a watch's last output line. */
  detail: z.string().optional(),
  /** Whether `chat.running_stop` would do anything: false once it has ended. */
  canStop: z.boolean(),
  endedAt: z.number().int().nonnegative().optional(),
};

export const RunningItem = z.discriminatedUnion('kind', [
  z
    .object({
      ...RunningItemBase,
      kind: z.literal('agent'),
      model: z.string().min(1).optional(),
      /** The parent's tool-use id for the patch_agent call that created it; matches the `callId` of that chat.tool_call. */
      callId: z.string().min(1).optional(),
      /** The current run is a follow-up wake of a settled agent. */
      followUp: z.boolean().optional(),
      /** Parked on a usage limit: alive, and resumes by itself (at `resetsAt` when known). */
      outOfCredit: z
        .object({ resetsAt: z.number().int().positive().optional() })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      ...RunningItemBase,
      kind: z.literal('watch'),
      command: z.string(),
      /** Where its output is written, for the terminal's tail. */
      outputFile: z.string().min(1),
      timeoutSec: z.number().int().positive().optional(),
      checkInSec: z.number().int().positive().optional(),
      nextCheckInAt: z.number().int().optional(),
      exitCode: z.number().int().nullable().optional(),
      timedOut: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...RunningItemBase,
      kind: z.literal('process'),
      pid: z.number().int().positive(),
      command: z.string(),
    })
    .strict(),
]);
export type RunningItem = z.infer<typeof RunningItem>;

/**
 * Everything running in the chat, WHOLE: a surface replaces its list with
 * `items` and never patches it. Newest-started first, ended items after the
 * live ones (the host keeps the ten most recent ended). Sent whenever the list
 * changes, and with the first page of `chat.history`, empty when nothing runs.
 * Detail-level: only surfaces watching the chat receive it. The sidebar's
 * counts are `chat.state`'s `backgroundTasks` / `runningAgents`.
 */
export const ChatRunningEvent = z
  .object({
    type: z.literal('chat.running'),
    chatId: z.string().min(1),
    items: z.array(RunningItem),
    /** A source the host could not read, said rather than shown as nothing running. */
    problems: z
      .array(z.object({ kind: z.enum(['process']), message: z.string() }).strict())
      .optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatRunningEvent = z.infer<typeof ChatRunningEvent>;

/**
 * Stop one item of the chat's list, whatever it is: the host routes it to the
 * item's owner (an agent, a watch's process group, a stray process and what it
 * started). No reply: the list that follows shows the item ended, and a stop
 * that cannot be done comes back as `chat.error`.
 */
export const ChatRunningStopEvent = z
  .object({
    type: z.literal('chat.running_stop'),
    chatId: z.string().min(1),
    itemId: z.string().min(1),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatRunningStopEvent = z.infer<typeof ChatRunningStopEvent>;

/**
 * A user turn that arrived while the chat was already `running` has been
 * QUEUED behind the in-flight turn (spec/04 ## Message queueing — parity with
 * Claude Code's type-ahead). The host runs queued turns serially in arrival
 * order once the current turn finishes. Surfaces render queued messages in a
 * distinct pending style and may cancel one with `chat.unqueue_request`.
 *
 * Live-only (like `chat.message_delta`): NOT persisted, NOT replayed by the
 * host. The server keeps the current queue and re-sends one of these per waiting
 * message to a surface that asks for the chat's replay.
 * `queueSeq` is a per-chat monotonic counter giving a stable render order.
 */
/**
 * When a waiting message goes in, as the server will do it. `tool`: handed to
 * the running turn at its next tool boundary. `turn`: runs as its own turn, once
 * the running one ends (or at once when none is running). `held`: nothing goes
 * in until `reason` clears: `approval` (the person's answer to an approval),
 * `host_away`, `memory` (the host is too short of memory to start work). A usage
 * limit is not a hold here: the message goes to the host, which owns the owed turn. `stuck`: it has waited past the server's
 * threshold with no turn running and nothing the server is waiting on; the
 * server is retrying it and says so rather than leave it silent.
 */
export const QueueDelivery = z
  .object({
    when: z.enum(['tool', 'turn', 'held', 'stuck']),
    reason: z.enum(['approval', 'host_away', 'memory']).optional(),
    /** ms-epoch the message entered this delivery state. */
    since: z.number().int().nonnegative(),
  })
  .strict();
export type QueueDelivery = z.infer<typeof QueueDelivery>;

export const ChatQueuedEvent = z
  .object({
    type: z.literal('chat.queued'),
    chatId: z.string().min(1),
    /** The surface-supplied idempotency key of the queued turn (same space as `chat.input`). */
    localId: z.string().min(1),
    /**
     * The queued turn's text as the user typed it (so any surface can render
     * it, not just the sender) — never the prompt the host builds around it.
     * Re-sent with the same `localId`/`queueSeq` when the text is edited.
     */
    message: z.string(),
    /** Per-chat monotonic queue position for stable ordering across surfaces. */
    queueSeq: z.number().int().nonnegative(),
    /**
     * True when this turn needs a run of its own (a fork, job, hook or goal
     * resubmit, or a side-branch message), so it can only go in once the
     * running turn ends. Absent for a plain message, which the host hands to
     * the agent at the next tool boundary (spec/04 § Message queueing).
     */
    ownTurn: z.boolean().optional(),
    /**
     * When the server will actually put this message in (spec/04 § Message
     * queueing), re-sent with the same `localId`/`queueSeq` whenever it
     * changes. Absent when the server has not worked it out: a surface then does.
     */
    delivery: QueueDelivery.optional(),
    /** The chat that sent it, when another chat did (`chat.message.from`). */
    from: ChatSender.optional(),
    /** What Patch says started it (`chat.message.line`), so a waiting agent return reads as one. */
    line: SystemLine.optional().catch(undefined),
    /** The card it answers, so every surface keeps the card out of its dock while the answer waits. */
    answers: DecisionAnswer.optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatQueuedEvent = z.infer<typeof ChatQueuedEvent>;

/**
 * A previously-`chat.queued` turn has left the queue — either because it is now
 * being RUN (`reason: 'running'`, the normal case: the surface flips it from
 * pending to a live user turn), because it was CANCELLED before running
 * (`reason: 'cancelled'`, via `chat.unqueue_request`), or because the agent
 * took it in at a tool boundary of the turn already running
 * (`reason: 'running'` with `delivered: true`, spec/04 § Message queueing). Live-only.
 */
export const ChatDequeuedEvent = z
  .object({
    type: z.literal('chat.dequeued'),
    chatId: z.string().min(1),
    localId: z.string().min(1),
    reason: z.enum(['running', 'cancelled']),
    /**
     * Set with `reason: 'running'` when the message did not start a turn of its own
     * but was taken in by the turn already running, at a tool boundary (spec/04 §
     * Message queueing). It is a field, not a reason value, so a reader that does not
     * know it still reads the ordinary `running`; an unknown ENUM value would be
     * refused as malformed, an unknown field is not.
     */
    delivered: z.literal(true).optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatDequeuedEvent = z.infer<typeof ChatDequeuedEvent>;

/**
 * The server refused a queue control (`chat.unqueue_request`,
 * `chat.promote_request`, `chat.edit_queued_request`) instead of doing it. Sent
 * only to the surface that asked. `delivered`: the message is already with the
 * host or was taken in, so there is nothing left to cancel, move or edit.
 * `unknown`: the server holds no such message. Live-only, no `seq`.
 */
export const ChatQueueRefusedEvent = z
  .object({
    type: z.literal('chat.queue_refused'),
    chatId: z.string().min(1),
    localId: z.string().min(1),
    action: z.enum(['unqueue', 'promote', 'edit']),
    reason: z.enum(['delivered', 'unknown']),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatQueueRefusedEvent = z.infer<typeof ChatQueueRefusedEvent>;

/**
 * One track of a chat's branch graph (spec/04 § Branching). A chat starts with
 * a single root branch (`parentBranchId: null`, `forkFromSeq: null`); editing a
 * user turn forks a new branch from that turn's seq.
 */
export const ChatBranch = z
  .object({
    branchId: z.string().min(1),
    /** The branch this one forked from; `null` for the root track. */
    parentBranchId: z.string().min(1).nullable(),
    /** Seq of the user turn this branch forked at; `null` for the root track. */
    forkFromSeq: z.number().int().nonnegative().nullable(),
    /** Short label for the track (`main`, `edit 1`, …). */
    label: z.string().min(1),
    /** ms epoch the branch was created. */
    createdAt: z.number().int(),
    /**
     * True for a side thread (spec/04 § Side threads): `forkFromSeq` names a
     * message this track SHARES with its parent, unlike an edit fork, where
     * the message at `forkFromSeq` is being replaced. Absent/false means an
     * edit fork.
     */
    sideThread: z.literal(true).optional(),
    /**
     * A side branch's own name (spec/04 § Branching — "Side branches get a
     * name"), derived like a chat name from its first message and
     * renameable (`chat.branch_rename_request`). `null`/absent until
     * generated. Meaningless for the root/edit-fork tracks, which take their
     * label from `label` instead.
     */
    name: z.string().min(1).nullable().optional(),
    /**
     * True once this branch has posted its conclusion back into its parent
     * track (spec/04 § Send back). One-way — set and never cleared.
     */
    sentBack: z.literal(true).optional(),
    /**
     * True while this branch has a turn actually in flight on its own pump
     * (spec/04 § Parallel branches; spec/14 § Side threads panel — tab status
     * dot). Absent means idle. This is the one live per-branch signal the
     * host surfaces beyond permission requests — everything else about a
     * side branch's content is pull-based (a history request naming
     * the branch, answered by the server).
     */
    running: z.literal(true).optional(),
  })
  .strict();
export type ChatBranch = z.infer<typeof ChatBranch>;

/**
 * Surface → host rename of a SIDE BRANCH (spec/04 § Branching — "Side
 * branches get a name … renameable"). Mirrors `chat.rename_request`'s shape
 * for the chat itself. `name: null` is refused — unlike a chat, a branch has
 * no folder-derived fallback label to clear back to; renaming a branch to
 * nothing is not a thing a surface can ask for.
 */
export const ChatBranchRenameRequestEvent = z
  .object({
    type: z.literal('chat.branch_rename_request'),
    chatId: z.string().min(1),
    branchId: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();
export type ChatBranchRenameRequestEvent = z.infer<typeof ChatBranchRenameRequestEvent>;

/**
 * User-triggered send back (spec/04 § Send back; spec/14 § Side threads panel
 * — "Send back to chat" button). Does the SAME thing the agent's own
 * `patch_send_back` tool does (`ChatRunner.sendBackToParent`) — summarises the
 * branch's conclusion and posts it into the parent track — but is invoked
 * directly from a surface rather than requiring a turn to be running on the
 * branch and call the tool itself. Refused the same way the tool is: no
 * parent (the root branch), or already sent back once.
 */
export const ChatSendBackRequestEvent = z
  .object({
    type: z.literal('chat.send_back_request'),
    chatId: z.string().min(1),
    branchId: z.string().min(1),
  })
  .strict();
export type ChatSendBackRequestEvent = z.infer<typeof ChatSendBackRequestEvent>;

/**
 * The chat's track graph (spec/04 § Branching). Emitted on fork, on track
 * switch, and by the server with a history answer so a surface learns the
 * graph without a separate request. Out-of-band: carries no `seq` and is not
 * part of the replayable event stream — it describes the chat, not a turn.
 *
 * `branches` is ordered oldest-first (root first), so a surface can render a
 * fork point's tracks in creation order without sorting.
 */
export const ChatBranchesEvent = z
  .object({
    type: z.literal('chat.branches'),
    chatId: z.string().min(1),
    activeBranchId: z.string().min(1),
    branches: z.array(ChatBranch),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatBranchesEvent = z.infer<typeof ChatBranchesEvent>;

export const ChatErrorEvent = z
  .object({
    type: z.literal('chat.error'),
    chatId: z.string().min(1),
    /**
     * Discriminator object — `code` is stable for branching (folder missing,
     * SDK fail, stale Claude session, etc.); `message` is human-readable
     * (the original error message — surfaces show this in the toast). See
     * `ChatErrorCode` for the enumeration.
     */
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string(),
        provider: ProviderError.optional(),
      })
      .strict(),
    /** The error's place in the chat's replayable stream; absent for one raised outside any chat's stream. */
    seq: z.number().int().nonnegative().optional(),
    /**
     * The canonical seq of the persisted `chat.message` (role user) this
     * error terminates, when the host knows it (an in-flight turn always
     * does; a handful of out-of-band refusals with no turn in progress
     * don't, and omit it). NOT the turn's `chat.input.localId` — the host
     * always persists and echoes that user message (clearing the surface's
     * optimistic `localId` on reconciliation) BEFORE the SDK query that can
     * fail even starts, so by the time this event can arrive the originating
     * message's `localId` is already gone; its seq is the only identity that
     * survives that reconciliation. Lets a surface attach the failure to the
     * originating message (spec/12 § Guaranteed input delivery) instead of
     * rendering a standalone error line. Absent when no message is
     * attached to the failure.
     */
    causeSeq: z.number().int().gte(0).optional(),
    ...recordBranchField,
    /**
     * The `localId` of the `chat.input` this error refused, when the host
     * would not take a message at all (spec/12 § Chat status): a message the
     * server held for it is then no longer queued.
     */
    rejectedLocalId: z.string().min(1).optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type ChatErrorEvent = z.infer<typeof ChatErrorEvent>;

/** Server-emitted when THAT host WS connects. */
export const HostOnlineEvent = z
  .object({
    type: z.literal('host.online'),
    ...hostIdField,
  })
  .strict();
export type HostOnlineEvent = z.infer<typeof HostOnlineEvent>;

/** Server-emitted on THAT host's WS drop or heartbeat timeout. */
export const HostOfflineEvent = z
  .object({
    type: z.literal('host.offline'),
    ...hostIdField,
    /**
     * Why, when the host said so itself before it went (it was restarting and did not come
     * back). Older servers also send a guess, such as `asleep`.
     */
    reason: z.string().optional(),
  })
  .strict();
export type HostOfflineEvent = z.infer<typeof HostOfflineEvent>;

/** One group of look-alike processes using memory on a host: "5 vitest, 11 GB". */
export const HostProcessGroup = z
  .object({
    name: z.string().min(1).max(64),
    count: z.number().int().gte(1),
    rssBytes: z.number().int().gte(0),
  })
  .strict();
export type HostProcessGroup = z.infer<typeof HostProcessGroup>;

/**
 * Host → server, every few seconds with the host's heartbeat: how the host
 * itself is coping. Fields a platform cannot measure are absent, never zero.
 * The server reads only the memory and swap figures (spec/03 § Host health); the
 * rest is there for older servers. Never relayed to surfaces.
 */
export const HostHealthEvent = z
  .object({
    type: z.literal('host.health'),
    ...hostIdField,
    memTotalBytes: z.number().int().gte(0).optional(),
    memAvailableBytes: z.number().int().gte(0).optional(),
    swapTotalBytes: z.number().int().gte(0).optional(),
    swapUsedBytes: z.number().int().gte(0).optional(),
    load1: z.number().gte(0),
    cpuCount: z.number().int().gte(1),
    /** Worst delay of the host process's own event loop since the last report. */
    eventLoopLagMs: z.number().gte(0),
    /** Milliseconds between reports, so the server knows when one is late. */
    intervalMs: z.number().int().gte(1),
    topProcesses: z.array(HostProcessGroup).max(5),
  })
  .strict();
export type HostHealthEvent = z.infer<typeof HostHealthEvent>;

/**
 * One resource a host is running short of. Sent only by older servers; nothing
 * shows it.
 */
export const HostStrainItem = z
  .object({
    resource: z.enum(['disk', 'memory', 'cpu']),
    usedPercent: z.number().int().gte(0),
    critical: z.boolean().optional(),
  })
  .strict();
export type HostStrainItem = z.infer<typeof HostStrainItem>;

/**
 * Host → server: one backend's credential on one host is missing or expired
 * (spec/10 § Backend credentials). Names BOTH the host and the backend —
 * a host with two backends can be authenticated on one and not the other, and
 * Settings offers that backend's routes to a credential.
 */
export const HostUnauthenticatedEvent = z
  .object({
    type: z.literal('host.unauthenticated'),
    ...hostIdField,
    backendId: z.string().min(1),
    reason: z.string(),
  })
  .strict();
export type HostUnauthenticatedEvent = z.infer<typeof HostUnauthenticatedEvent>;

/**
 * One MCP server a host wires into every chat it runs (Settings → MCP), beside
 * Patch's own tools server, which is always on and is not in this list. It is
 * either a stdio process the host starts (`command` with `args`, `env` added to
 * its environment) or a remote Streamable HTTP server (`url`; its bearer
 * token, if it needs one, is the account's, held with its secrets by URL, never
 * stored here). `name` is how the chat's tools are prefixed (`mcp__<name>__…`), so names
 * are unique per host and `patch` is reserved.
 *
 * `enabled` is the Agent switch (the server's tools reach every chat's agent),
 * `voice` the Voice switch (they reach the voice agent on a call). Every tool of
 * a server is on for the voice unless named in `voiceOff`: only the turned-off
 * names are stored, so a tool the server adds later is simply on.
 */
/** Is this text empty, or a JSON object? */
export function isJsonObjectText(text: string): boolean {
  if (text.trim() === '') return true;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

const McpServerBase = {
  name: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .refine((n) => n !== 'patch', { message: '"patch" is reserved for Patch\'s own tools' }),
  enabled: z.boolean(),
  // Chosen when the server is saved (a new one starts on); never assumed.
  voice: z.boolean(),
  voiceOff: z.array(z.string().min(1)).default([]),
};
export const McpServerConfig = z.union([
  z
    .object({
      ...McpServerBase,
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string()),
    })
    .strict(),
  z
    .object({
      ...McpServerBase,
      url: z.string().url(),
    })
    .strict(),
]);
export type McpServerConfig = z.infer<typeof McpServerConfig>;
export type StdioMcpServerConfig = Extract<McpServerConfig, { command: string }>;
export type HttpMcpServerConfig = Extract<McpServerConfig, { url: string }>;

/** The groups of Patch's own tools a user can switch off, for the voice and for every chat's agent (Settings → Tools). */
export const ToolGroup = z.enum(['chats', 'timers', 'screens', 'tv']);
export type ToolGroup = z.infer<typeof ToolGroup>;

/** One tool a server offers right now, as Settings lists it. */
export const McpToolInfo = z.object({ name: z.string().min(1), description: z.string() }).strict();
export type McpToolInfo = z.infer<typeof McpToolInfo>;

/** What the host last read from one MCP server: its tools, or why it could not. */
export const McpServerTools = z.union([
  z.object({ tools: z.array(McpToolInfo) }).strict(),
  /** The server refused the read with a 401: it needs a sign-in or a token. */
  z.object({ needsAuth: z.literal(true) }).strict(),
  z.object({ error: z.string().min(1) }).strict(),
]);
export type McpServerTools = z.infer<typeof McpServerTools>;

/** Where in Claude Code's config one of its MCP servers is written (spec/02 § Claude Code's MCP servers). */
export const ClaudeMcpOrigin = z
  .object({
    /** `settings`: `~/.claude/settings.json`; `claude`: the global `mcpServers` of Claude's config; `project`: that config's entry for `folder`; `mcpjson`: `folder/.mcp.json`. */
    file: z.enum(['settings', 'claude', 'project', 'mcpjson']),
    /** The project's folder: present for `project` and `mcpjson`. */
    folder: z.string().min(1).optional(),
  })
  .strict();
export type ClaudeMcpOrigin = z.infer<typeof ClaudeMcpOrigin>;

/** How one of Claude Code's servers is reached, as its config writes it. */
export const ClaudeMcpTarget = z.union([
  z
    .object({
      command: z.string().min(1),
      args: z.array(z.string()),
      env: z.record(z.string(), z.string()),
    })
    .strict(),
  z.object({ url: z.string().url() }).strict(),
]);
export type ClaudeMcpTarget = z.infer<typeof ClaudeMcpTarget>;

/** One MCP server in Claude Code's config, as a host reports it. */
export const ClaudeMcpEntry = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    origin: ClaudeMcpOrigin,
    /** As written in the file; absent when it has neither a command nor an address. */
    server: ClaudeMcpTarget.optional(),
    /** The address it is reached at: its `url`, or the address a stdio `mcp-remote` bridge names. */
    remoteUrl: z.string().url().optional(),
    /** This host has it switched on (the default). */
    on: z.boolean(),
    /** Why the host cannot load it. */
    problem: z.string().min(1).optional(),
  })
  .strict();
export type ClaudeMcpEntry = z.infer<typeof ClaudeMcpEntry>;

/** The whole list, names unique. */
export const McpServerList = z
  .array(McpServerConfig)
  .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length, {
    message: 'MCP server names must be unique',
  });

// ---------------------------------------------------------------------------
// Shared settings (spec/01 § Settings)
// ---------------------------------------------------------------------------

/** Per-feature voice config (spec/07): speech to text, dictation, meetings, voice devices. */
export const VoiceConfigSetting = z
  .object({
    speechToText: SpeechToTextEngine,
    dictation: DictationSetting,
    meeting: MeetingEngine,
  })
  .strict();
export type VoiceConfigSetting = z.infer<typeof VoiceConfigSetting>;

/** `HH:MM` on a 24-hour clock, in the server's local zone. */
/** `Send to my phone after` (spec/01 § Settings): 1 minute, 5 minutes, or only when the screen locks. */
export const SendToPhoneAfter = z.enum(['1m', '5m', 'lock']);

/**
 * How much one signed-in device is told: everything, only what needs the user
 * (permission prompts, questions, failures, calls, sign-ins), or nothing. A
 * device absent from `deviceNotifications` is on `all`.
 */
export const NotificationLevel = z.enum(['all', 'urgent', 'off']);
export type NotificationLevel = z.infer<typeof NotificationLevel>;
export type SendToPhoneAfter = z.infer<typeof SendToPhoneAfter>;

const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * Every setting that is not tied to one host (spec/01 § Settings). The
 * server stores it, every host runs from the copy in the last snapshot.
 */
/** How many of a chat's last messages a call's start context holds, word for word (`voiceStartMessages`). */
export const VOICE_START_MESSAGES_MIN = 1;
export const VOICE_START_MESSAGES_MAX = 100;
export const DEFAULT_VOICE_START_MESSAGES = 10;
export const DIRECT_CALL_VAD_THRESHOLD_MIN = 0;
export const DIRECT_CALL_VAD_THRESHOLD_MAX = 1;
export const DIRECT_CALL_TURN_COMPLETE_MIN = 0;
export const DIRECT_CALL_TURN_COMPLETE_MAX = 1;
export const STT_NO_SPEECH_THRESHOLD_MIN = 0;
export const STT_NO_SPEECH_THRESHOLD_MAX = 1;
/** A log-probability: any value up to 0 (certain), with no floor. */
export const STT_LOGPROB_THRESHOLD_MAX = 0;
export const DIRECT_CALL_END_BAND_MIN = 0;
export const DIRECT_CALL_END_BAND_MAX = 1;
/** Every direct-call timing is a whole number of milliseconds from 0, with no upper limit. */
const DirectCallMs = z.number().int().nonnegative();
export const DICTATION_PAUSE_SECONDS_MIN = 1;
export const DICTATION_PAUSE_SECONDS_MAX = 30;
/** The pauses Settings offers; any value in range can be set through the CLI. */
export const DICTATION_PAUSE_CHOICES = ['2', '3', '5', '8', '10', '15'] as const;

/**
 * What happens after a turn meets a TEMPORARY limit (spec/10 § When an account
 * hits a limit). The turn always pauses visibly with the reset time first; then
 * exactly one of these applies:
 *
 *   resume_at_reset  the turn waits on its own account and runs again at the reset.
 *   other_account    the turn moves to another account of the same provider that
 *                    has room; when none has, it waits for the first of them to
 *                    reset and runs there.
 *   switch_provider  the turn waits, and the chat offers a switch to another
 *                    provider (the provider-switch flow, decision 13). Nothing is
 *                    switched without the user.
 *
 * Out of credit and signed out are not limits: they stop and ask whatever this says.
 */
export const LimitBehaviour = z.enum(['resume_at_reset', 'other_account', 'switch_provider']);
export type LimitBehaviour = z.infer<typeof LimitBehaviour>;
export const DEFAULT_LIMIT_BEHAVIOUR: LimitBehaviour = 'other_account';

/** How open a chat's provider context notes start; stored as `off`, `summary` or `full`. */
export const ContextNotesVerbosity = z.enum(['off', 'summary', 'full']);
export type ContextNotesVerbosity = z.infer<typeof ContextNotesVerbosity>;

/** How Settings names each, the same on every surface. */
export const CONTEXT_NOTES_LABELS: Record<ContextNotesVerbosity, string> = {
  off: 'Hidden',
  summary: 'Collapsed',
  full: 'Open',
};

/** How Settings names each behaviour, the same on every surface. */
export const LIMIT_BEHAVIOUR_LABELS: Record<LimitBehaviour, string> = {
  resume_at_reset: 'Resume when the limit resets',
  other_account: 'Continue on another account',
  switch_provider: 'Offer to switch provider',
};

/** The choices Settings offers for Pause when quiet for, in minutes; 0 is off. */
export const PAUSE_WHEN_QUIET_CHOICES = [0, 2, 5, 10, 30] as const;
export const PauseWhenQuietMinutes = z.union([
  z.literal(0),
  z.literal(2),
  z.literal(5),
  z.literal(10),
  z.literal(30),
]);
export type PauseWhenQuietMinutes = z.infer<typeof PauseWhenQuietMinutes>;

/** When finished chats are sent to the Manager (spec/06 § Finished chats). */
export const ManagerWake = z.enum(['off', 'each', 'batched']);
export type ManagerWake = z.infer<typeof ManagerWake>;

/** The batch intervals Settings offers, in minutes. */
export const MANAGER_WAKE_INTERVAL_CHOICES = [5, 15, 30, 60, 120, 240, 480, 1440] as const;

/** `SharedSettings.backgroundAccount` when no account is named. */
export const BACKGROUND_ACCOUNT_AUTO = 'auto';

/** Stored in settings.json and read by nothing. Optional and never written, so a file that still holds them parses; `settings-strip.mjs` removes them. */
const UNREAD_SETTINGS = {
  sweepMessagesPerChat: z.number().int().positive().optional(),
  sweepPrompt: z.string().min(1).optional(),
  sweepModel: z.string().min(1).optional(),
  sweepSpeak: z.boolean().optional(),
  chatNameInterval: z.number().int().nonnegative().optional(),
  linkSummaryPrompt: z.string().min(1).optional(),
  needsYouReminderMinutes: z
    .union([z.literal(0), z.literal(10), z.literal(30), z.literal(60)])
    .optional(),
  // The built-in backups, removed: their snapshots stay on disk untouched.
  backup: z
    .object({
      enabled: z.boolean(),
      everyHours: z.number().int().min(1).max(720),
      directory: z.string().trim(),
      keep: z.number().int().min(1).max(1000),
    })
    .strict()
    .optional(),
};

export const SharedSettings = z
  .object({
    ...UNREAD_SETTINGS,
    /** Whether the experimental Terminal feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalTerminal: z.boolean().default(false),
    /** Whether the experimental Editor feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalEditor: z.boolean().default(false),
    /** Whether the experimental Manager feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalManager: z.boolean().default(false),
    /** Whether the experimental Batch feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalBatch: z.boolean().default(false),
    /** Whether the experimental Calls feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalCalls: z.boolean().default(false),
    /** Whether the experimental Meetings feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalMeetings: z.boolean().default(false),
    /** Whether the experimental ComputerUse feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalComputerUse: z.boolean().default(false),
    /** Whether the experimental PhoneControl feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalPhoneControl: z.boolean().default(false),
    /** Whether the experimental Dictation feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalDictation: z.boolean().default(false),
    /** Whether the experimental Hooks feature is shown (see `EXPERIMENTAL_FEATURES`). Settings → Experimental features. */
    experimentalHooks: z.boolean().default(false),
    /** Whether the Inbox page is shown; Settings → Experimental features. */
    experimentalInbox: z.boolean(),
    /** Whether the Tasks grouping is shown (spec/04 § Tasks); Settings → Experimental features. */
    experimentalTasks: z.boolean().default(false),
    /** Whether Screens and TV are offered; Settings → Experimental features. */
    experimentalScreens: z.boolean().default(false),
    /** Whether Views (lasting screens an agent keeps current and the user marks) are offered; Settings → Experimental features. */
    experimentalViews: z.boolean().default(false),
    /** Whether messages can be read aloud; Settings → Experimental features. */
    experimentalReadAloud: z.boolean().default(false),
    /** Whether the Getting started card in the sidebar has been hidden for good. Per account. */
    introDismissed: z.boolean(),
    /** Getting started steps the person dropped with their own ×. Per account, so a step dropped on one device stays dropped on the rest. `introDismissed` hides the whole card. */
    guideStepsDismissed: z.array(z.string().min(1).max(40)).max(32).default([]),
    // ---- server-acted preferences ----
    /** What an agent may do that needs a person's say (spec/10 § Callers): refused, asked about, or always allowed. Only a person on an app changes it. */
    sensitiveActions: SensitiveActionsMode.default('ask'),
    /** What agents may do, group by group (spec/10 § Agent access). `sensitiveActions` is worked out from `patch`, and refused when written. Only a person on an app changes it. */
    agentAccess: AgentAccess.default(DEFAULT_AGENT_ACCESS),
    /** The mode new chats start in, for each provider by its id. A provider with none starts in `auto`, or Ask first where it has no `auto`. `permissionModeDefault` is worked out from it for apps and hosts that predate it. */
    permissionModes: z.record(z.string().min(1), PermissionMode).default({}),
    /** Whether work a webhook starts always asks, or follows the account's settings (spec/08 § Outside content). Only a person on an app changes it. */
    outsideContent: OutsideContentMode.default('ask'),
    /** Derived from `sensitiveActions` (true only under Always allow) for hosts and apps that predate it; never written. */
    agentsControlChats: z.boolean().default(false),
    /** Public metadata served at `/agent` for this deployment's Web Bot Auth identity. */
    agentIdentity: z
      .object({
        enabled: z.boolean().default(false),
        name: z.string().trim().min(1).max(80),
        description: z.string().trim().min(1).max(500),
        operator: z.string().trim().max(200).default(''),
        contact: z.string().trim().max(200),
      })
      .strict(),
    /**
     * When finished chats are sent to the Manager (spec/06 § Finished chats):
     * not at all, a turn as each one finishes, or one turn per
     * `managerWakeIntervalMinutes`. Defaulted so a snapshot from an older
     * server still reads.
     */
    managerWake: ManagerWake.default('off'),
    /** The batch interval for `managerWake: 'batched'`, in minutes. */
    managerWakeIntervalMinutes: z.number().int().positive().default(30),
    /** The address Patch Voice reaches this server at (spec/07 § Voice-only app): an https URL, or loopback http for a local stack. `''` is unset, and the pairing code's address is used. */
    voiceAppAddress: z
      .string()
      .refine(isVoiceAppAddress, 'The Voice-only app address must be an https URL')
      .default(''),
    /** Retired: a host ignores it. Still sent because a host from when the Manager's session was bounded requires it, and starts a fresh one after this many messages. */
    managerContextWindow: z.number().int().positive(),
    /** The model the meeting notes pass runs on. */
    meetingAnalysisModel: z.string().min(1),
    /** The model that repairs mis-heard names in transcript lines before analysis. */
    meetingCleanupModel: z.string().min(1),
    /** The speech-to-text model for meetings: a faster-whisper model directory (local) or a Groq model name. Empty is the host's own configured model. */
    meetingTranscriptionModel: z.string(),
    /** Seconds between analysis passes at the Normal meeting speed. */
    meetingAnalyseSeconds: z.number().int().min(5).max(300),
    /** The model the live research pass (web search) runs on. */
    meetingResearchModel: z.string().min(1),
    /** The least number of seconds between live research passes: each one is a model plus web search. */
    meetingResearchSeconds: z.number().int().min(15).max(900),
    // ---- goals (spec/04 § Goals), applied on every host ----
    /** Minutes between check-ins for a background task that has not set its own. */
    watchCheckInMinutes: z.number().int().positive(),
    /** The model that judges every chat's goal, whichever provider the chat runs on. */
    goalModel: z.string().min(1),
    /**
     * The account's IANA time zone (spec/01 § Settings): what every time an
     * agent or the voice is shown is told in, and what the rotation time and
     * the TV bedtime are read in. Empty until the first surface sets it.
     */
    timezone: z.string().refine(
      (tz) => tz === '' || isValidTimeZone(tz),
      (tz) => ({
        message: `invalid IANA timezone: "${tz}"`,
      }),
    ),
    addressWord: z.string().min(1).max(32),
    /** Every surface and host logs everything (spec/21). Set only from the CLI; absent is off. */
    developerLogging: z.boolean().optional(),
    reach: z.enum(['notify', 'auto-notify']),
    /** How long a computer may sit idle before notifications go to the phone (spec/09 § Presence heuristic). */
    sendToPhoneAfter: SendToPhoneAfter,
    /** Per signed-in device, by surface id: how much it is notified. Written whole; synced to every device. */
    deviceNotifications: z.record(z.string().min(1), NotificationLevel),
    defaultModel: z.string().min(1),
    /** The model a job's chat runs on unless the job's action names its own. */
    jobDefaultModel: z.string().min(1),
    /** The model a `patch_agent` child runs on unless the call names one; otherwise it follows its parent. */
    agentDefaultModel: z.string().min(1),
    /** The model a chat an agent creates with `patch_spawn` runs on unless the call names one; absent, it runs on `defaultModel`. */
    spawnDefaultModel: z.string().min(1).optional(),
    specialThreadModel: z.string().min(1),
    rotationEnabled: z.boolean(),
    rotationTime: TimeOfDay,
    suppressProviderSwitchWarning: z.boolean(),
    providerContextVerbosity: ContextNotesVerbosity,
    // ---- applied on every host ----
    voiceConfig: VoiceConfigSetting,
    /** How every call button starts a call: proxy (the voice agent) or direct (spec/07 § Two kinds of call). */
    callMode: CallMode,
    /** How sharp the frames of a video call are: low, or high enough to read text (spec/07 § Video on a call). */
    videoSharpness: VideoSharpness,
    /** A call's cost passes this many US dollars and the call bar warns, and again at every multiple (spec/07 § Spend guards). */
    callCostWarnUsd: z.number().positive(),
    /** Off by default: when on, a call ends when its cost reaches `callCostAutoStopUsd`. */
    callCostAutoStop: z.boolean(),
    /** The cost, in US dollars, an automatic shut-off ends a call at. */
    callCostAutoStopUsd: z.number().positive(),
    /** The chat's last this-many messages, word for word, are what a call starts knowing (spec/07 § Keeping voice and text as one conversation). */
    voiceStartMessages: z
      .number()
      .int()
      .min(VOICE_START_MESSAGES_MIN)
      .max(VOICE_START_MESSAGES_MAX),
    /** People recognised by voice on a voice device (spec/16 § Who is speaking). */
    voiceProfiles: z.array(VoiceProfile).max(VOICE_PROFILES_MAX),
    /** How sure a voice match must be (cosine similarity); Settings offers relaxed, normal and strict. */
    voiceMatchThreshold: z.number().min(0.5).max(0.99),
    /**
     * Voice devices and screens (by surface id) the owner chose to trust: everyone who speaks to
     * one is the owner unless recognised as someone else (spec/16 § Who is speaking).
     */
    voiceTrustedDevices: z
      .array(z.string().min(1).max(64))
      .max(VOICE_TRUSTED_DEVICES_MAX)
      .default([]),
    /**
     * Dictation mode: quiet this long after speech sends what was said, finished
     * or not (spec/07 § Dictation mode). With turn detection on, this is the
     * backstop for a turn the model never called finished.
     */
    dictationPauseSeconds: z
      .number()
      .min(DICTATION_PAUSE_SECONDS_MIN)
      .max(DICTATION_PAUSE_SECONDS_MAX),
    /** Dictation mode asks Smart Turn at each short pause whether the speaker has finished. */
    dictationTurnDetection: z.boolean(),
    /** Chats may read each device's installed app version (`patch surfaces list`); off until the user allows it; absent is off so a build from before it still reads settings. */
    shareAppVersions: z.boolean().optional(),
    /**
     * Direct calls: Silero's speech probability at or above which the microphone
     * is speech (spec/07 § Direct calls). Absent is Pipecat's default, 0.7; absent
     * rather than defaulted so a build from before it existed still reads settings.
     */
    directCallVadThreshold: z
      .number()
      .min(DIRECT_CALL_VAD_THRESHOLD_MIN)
      .max(DIRECT_CALL_VAD_THRESHOLD_MAX)
      .optional(),
    /** Direct calls: speech shorter than this many ms is not an utterance and does not cut a reply being read. Absent is Pipecat's default, 200. */
    directCallMinSpeechMs: DirectCallMs.optional(),
    /** Direct calls: speech this long, heard while a reply is being read, stops it (barge-in). Absent is Pipecat's `start_secs`, 200. */
    directCallInterruptMinSpeechMs: DirectCallMs.optional(),
    /**
     * Direct calls: this much quiet after speech before Smart Turn is asked whether
     * the speaker has finished. Absent is Pipecat's `stop_secs` with Smart Turn, 200.
     */
    directCallPauseMs: DirectCallMs.optional(),
    /** Direct calls: this much quiet ends the turn whatever Smart Turn says. Absent is Pipecat Smart Turn's `stop_secs`, 3000. */
    directCallTurnEndQuietMs: DirectCallMs.optional(),
    /** Direct calls: whether that quiet ends a turn at all. Off, only Smart Turn does. Absent is on. */
    directCallTurnEndQuietEnabled: z.boolean().optional(),
    /**
     * Direct calls: speech under way has stopped only this far below the speech
     * threshold (spec/07 § Direct calls). Absent is Silero's reference, 0.15;
     * absent so a build from before it existed still reads settings.
     */
    directCallEndBand: z
      .number()
      .min(DIRECT_CALL_END_BAND_MIN)
      .max(DIRECT_CALL_END_BAND_MAX)
      .optional(),
    /**
     * Direct calls: Smart Turn's probability at or above which the speaker has
     * finished and what was said is sent (spec/07 § Direct calls). Absent is
     * Smart Turn's own default, 0.5; absent so a build from before it existed
     * still reads settings.
     */
    directCallTurnComplete: z
      .number()
      .min(DIRECT_CALL_TURN_COMPLETE_MIN)
      .max(DIRECT_CALL_TURN_COMPLETE_MAX)
      .optional(),
    /** Direct calls with Deepgram Flux: the confidence at which Flux ends a turn. Absent is Deepgram's default, 0.7. */
    directCallFluxEotThreshold: z
      .number()
      .min(FLUX_EOT_THRESHOLD_MIN)
      .max(FLUX_EOT_THRESHOLD_MAX)
      .optional(),
    /** Direct calls with Flux: turns on eager end of turn at this confidence (logged only). Absent or null is off, as Deepgram's. */
    directCallFluxEagerEotThreshold: z
      .number()
      .min(FLUX_EAGER_EOT_THRESHOLD_MIN)
      .max(FLUX_EAGER_EOT_THRESHOLD_MAX)
      .nullable()
      .optional(),
    /** Direct calls with Flux: silence in ms after which Flux ends the turn whatever it thinks. Absent is Deepgram's default, 5000. */
    directCallFluxEotTimeoutMs: z
      .number()
      .int()
      .min(FLUX_EOT_TIMEOUT_MS_MIN)
      .max(FLUX_EOT_TIMEOUT_MS_MAX)
      .optional(),
    /**
     * Speech to text: a segment a Whisper-family engine itself calls not speech
     * (its `no_speech_prob` above this) is dropped (spec/07 § Not mistaking noise
     * for speech). Absent is OpenAI Whisper's own default, 0.6; absent so a build
     * from before it existed still reads settings.
     */
    sttNoSpeechThreshold: z
      .number()
      .min(STT_NO_SPEECH_THRESHOLD_MIN)
      .max(STT_NO_SPEECH_THRESHOLD_MAX)
      .optional(),
    /**
     * Speech-to-text: a Whisper-family segment whose own `avg_logprob` (the
     * model's average confidence in the words it wrote) is below this is dropped.
     * Absent is OpenAI Whisper's own `logprob_threshold`, -1.0; absent so a build
     * from before it existed still reads settings.
     */
    sttLogprobThreshold: z.number().max(STT_LOGPROB_THRESHOLD_MAX).optional(),
    /** Absent until one is chosen: each host then uses its Kokoro default. */
    kokoroVoice: z.string().min(1).optional(),
    /** Which engine speaks: absent is Kokoro. */
    ttsBackend: TtsBackendId.optional(),
    /** The ElevenLabs voice id to speak with, from the account's own list. */
    elevenLabsVoice: z.string().min(1).optional(),
    /** The OpenAI speech voice. */
    openaiVoice: z.string().min(1).optional(),
    /** The Gemini speech voice. */
    geminiVoice: z.string().min(1).optional(),
    /** The Deepgram Aura-2 voice (its model id, e.g. `aura-2-thalia-en`), from Deepgram's own list. */
    deepgramVoice: z.string().min(1).optional(),
    /** The DeepInfra voice: a model's named voice, `default`, or a voice cloned on the account. */
    deepinfraVoice: z.string().min(1).optional(),
    /** The DeepInfra speech model, any one DeepInfra lists. Absent until chosen. */
    deepinfraModel: z.string().min(1).optional(),
    cartesiaVoice: z.string().min(1).optional(),
    googleNeural2Voice: z.string().min(1).optional(),
    googleChirp3Voice: z.string().min(1).optional(),
    /** The ElevenLabs model calls speak with, one the live speech stream accepts. Absent: the low-latency model. */
    elevenLabsModel: z.string().min(1).optional(),
    /** The ElevenLabs model for speech outside a call (alerts, read-aloud): any model ElevenLabs lists. Absent: the full model. */
    elevenLabsSpeechModel: z.string().min(1).optional(),
    /**
     * The account's one voice agent setup (spec/07 § The voice agent): provider,
     * then each provider's model, voice and how it sounds.
     */
    voiceAgent: VoiceAgentSetting,
    /** Tone, per voice (`<provider>:<voice id>` → raw text). Goes into the voice's instructions as written. */
    voiceTones: VoiceTones,
    /**
     * Per signed-in device, by surface id: the engine its dictation runs on
     * (spec/07 § Dictation engines). A device absent here runs on its kind's
     * engine in `voiceConfig.dictation`. Written whole; synced to every device.
     */
    deviceDictation: z.record(z.string().min(1), DictationEngineSchema).optional(),
    /**
     * What direct calls run on, one setup for every device (spec/07 § Direct
     * calls). Absent until picked in Settings; nothing is chosen for the user.
     */
    directCall: DirectCallSetup.optional(),
    permissionModeDefault: PermissionMode,
    /**
     * The model endpoints local models and routers are reached at (spec/02 §
     * Provider adapters): each runs inside Codex or Claude Code by the API it
     * speaks (`modelEndpoints.ts`). Absent: none. An endpoint's key is a
     * shared secret (`endpointKeys`), never here.
     */
    modelEndpoints: ModelEndpoints.optional(),
    /**
     * Agent Client Protocol agents this account adds to the built-in ones, or
     * replaces by id (spec/02 § Provider adapters): each the command that
     * starts it speaking ACP, its label, and which provider keys it reads.
     * Absent: only the built-in agents. Each host offers the ones it can run.
     */
    acpAgents: z.array(AcpAgentConfig).max(32).optional(),
    /**
     * The values the user chose for each provider's OWN settings, keyed by
     * provider id then the setting's key (spec/10 § Provider settings). Only a
     * chosen value is here; each host writes it into the provider's own
     * configuration and writes nothing for a setting that is absent.
     */
    providerSettings: z.record(z.string(), z.record(z.string(), z.number())),
    /** Retired: a host ignores it. Still sent because a host from before chats were kept forever requires it, and deletes chats idle this many days; 0 means never. */
    cleanupPeriodDays: z.number().int().min(0).max(3650),
    /** Days an archived chat keeps the provider's own session data (its memory of the chat) before a host clears it, at startup. Patch's record of the chat is always kept. 0 means forever: nothing is cleared. */
    archivedSessionHistoryDays: z.number().int().min(0).max(3650).default(0),
    /** Which of the AI jobs Patch runs on its own are on (spec/02 § Automatic AI jobs). Written whole. */
    autoJobs: AutoJobSettings,
    /**
     * Snooze defaults (spec/04 § Snooze): the local hour that "Tomorrow" and
     * "Next Monday" wake at, and the hour the same-day evening preset wakes at.
     */
    snoozeMorningHour: z.number().int().min(0).max(23),
    snoozeEveningHour: z.number().int().min(0).max(23),
    /** What a turn does after it pauses on a temporary limit (`LimitBehaviour`). */
    limitBehaviour: LimitBehaviour,
    /**
     * Whether hosts install a published host build on their own (spec/02 §
     * Self-update). Off: a host stays on its build until someone presses Update
     * for it (or Update all) in Settings → Updates.
     */
    autoUpdateHosts: z.boolean(),
    /**
     * Whether the page and chat scroll position follows the user between
     * surfaces (spec/05 § Handover). Off: no surface reports its position and
     * none adopts another's.
     */
    syncPosition: z.boolean(),
    /**
     * The favourite folders in Files, by host id (spec/14 § Files). Absolute
     * paths on that host, in the order the user keeps them.
     */
    filePins: z.record(z.string().min(1), z.array(z.string().min(1))),
    /** The favourite files, held as `filePins` holds folders. */
    favouriteFiles: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
    questionExpiry: z.boolean(),
    questionExpirySeconds: z
      .number()
      .int()
      .min(QUESTION_EXPIRY_SECONDS_MIN)
      .max(QUESTION_EXPIRY_SECONDS_MAX),
    /** `null` = no explicit configuration. */
    harnessSkills: z.union([z.array(z.string().min(1)), z.literal('all')]).nullable(),
    harnessMemoryEnabled: z.boolean(),
    /**
     * The MCP servers every host adds to every chat, in order (Settings →
     * Tools). A host that cannot start an entry says so in its report and the
     * chat carries on without it.
     */
    harnessMcpServers: McpServerList,
    /** Whether Patch's own tools server is wired into every chat. */
    patchMcpEnabled: z.boolean(),
    /** Patch's own tool groups switched off for the voice. */
    voiceToolGroupsOff: z.array(ToolGroup),
    /** Patch's own tool groups switched off for every chat's agent. */
    agentToolGroupsOff: z.array(ToolGroup),
    /**
     * The text every host overlays onto its Claude Code `settings.json`
     * (Settings → Provider settings): a JSON object, or '' for nothing. Each
     * top-level key is written into the host's file; keys the host's file holds
     * and this text does not are left alone.
     */
    claudeSettingsJson: z.string().refine(isJsonObjectText, 'must be a JSON object'),
    /**
     * The user's edits of Patch's prompts (BUILD-PLAN § 1), one per catalogue id. A prompt absent
     * here is the default, so a better default reaches everyone who has not edited it. Written
     * as a merge by id (`SharedSettingsPatch.promptOverrides`), never replaced whole. Defaulted so
     * a settings snapshot from an older server still reads. The older prompt settings stay in the
     * snapshot, derived from this, until the minimum protocol next rises.
     */
    promptOverrides: PromptOverrides.default({}),
    /**
     * The ordered model list the small one-shot jobs run on (spec/02 § Small
     * jobs): the first entry is the set model, each later one a failover. No
     * empty list and no model named twice.
     */
    smallJobModels: z
      .array(z.string().min(1))
      .min(1)
      .refine((m) => new Set(m).size === m.length, 'a model is named twice'),
    /**
     * How a turn picks its account, per provider (spec/10 § Choosing an
     * account). `acp` is one strategy per ACP agent, by agent id; an agent
     * with none reads as `priority`.
     */
    accountStrategy: z
      .object({
        claude: AccountStrategy,
        codex: AccountStrategy,
        acp: z.record(z.string().min(1), AccountStrategy).optional(),
      })
      .strict(),
    /**
     * The Claude account chat titles and status summaries run on (spec/10 §
     * Choosing an account): an account id, or `auto` to choose the way a turn
     * does. Absent from an older server's settings, so it reads as `auto`.
     */
    backgroundAccount: z.string().min(1).default(BACKGROUND_ACCOUNT_AUTO),
    /**
     * The Claude account a folder's chats start on (spec/10 § Choosing an
     * account — folder accounts): a chat, job run or agent spawned in the folder
     * (or inside it) on that host is locked to it unless its spawn names another.
     * One entry per host and folder; set by the user, never by an agent.
     */
    folderAccounts: z
      .array(
        z
          .object({
            hostId: z.string().min(1),
            folder: z.string().min(1),
            accountId: z.string().min(1),
          })
          .strict(),
      )
      .default([]),
    /**
     * Whether an agent's `patch_call` rings (spec/07 § Agent-initiated voice).
     * Off: the tool answers that the user has turned calls off and nothing
     * rings. Defaulted so a settings snapshot from an older server still reads.
     */
    agentsCanCall: z.boolean().default(true),
    /**
     * Answer automatically in hands-free: an agent's call is answered by the
     * phone on its own instead of ringing — other playback pauses, the call
     * opens in hands-free, and playback resumes when it ends.
     */
    agentCallAutoAnswer: z.boolean().default(false),
    /**
     * Pause when quiet for (spec/07 § Pause): minutes with nothing said by
     * either side after which a call pauses. 0 is off.
     */
    pauseWhenQuietMinutes: PauseWhenQuietMinutes.default(0),
    /** Call sound volume (spec/07 § Call sounds): 0 is silent, 100 the loudest. */
    callSoundVolume: z
      .number()
      .int()
      .min(CALL_SOUND_VOLUME_MIN)
      .max(CALL_SOUND_VOLUME_MAX)
      .default(CALL_SOUND_VOLUME_DEFAULT),
    /**
     * Hands-free follow-up window (spec/07 § Session modes): seconds after Patch
     * stops speaking in which an utterance counts as addressed without the
     * address word. 0 is off; the default is 30.
     */
    handsFreeFollowUpSeconds: HandsFreeFollowUpSeconds.default(30),
  })
  .strict();
export type SharedSettings = z.infer<typeof SharedSettings>;
/** A write: any subset of the settings, other than the unread ones. */
export const SharedSettingsPatch = SharedSettings.omit({
  promptOverrides: true,
  ...(Object.fromEntries(Object.keys(UNREAD_SETTINGS).map((k) => [k, true])) as {
    [K in keyof typeof UNREAD_SETTINGS]: true;
  }),
})
  .partial()
  .extend({
    /** A merge by prompt id: an override sets that id, `null` removes it, other ids are untouched. */
    promptOverrides: PromptOverridesPatch.optional(),
  })
  .strict();
export type SharedSettingsPatch = z.infer<typeof SharedSettingsPatch>;

/**
 * The experimental features, one switch each (Settings → Experimental features).
 * Both settings pages render from this list, so a feature is added in one place.
 */
export const EXPERIMENTAL_FEATURES = [
  {
    key: 'experimentalTerminal',
    label: 'Terminal',
    description:
      'Terminal tabs and panels on a chat, and opening a background task in the terminal.',
  },
  {
    key: 'experimentalEditor',
    label: 'Editor',
    description: 'Open a chat’s files in the editor from the chat header.',
  },
  {
    key: 'experimentalManager',
    label: 'Manager',
    description: 'The Manager chat at the top of the list, and its settings page.',
  },
  {
    key: 'experimentalBatch',
    label: 'Batch view',
    description: 'The Batch option in the chat list view menu.',
  },
  {
    key: 'experimentalCalls',
    label: 'Voice calls',
    description: 'Call, video call and hands-free from a chat, and the voice call settings.',
  },
  {
    key: 'experimentalMeetings',
    label: 'Meeting mode',
    description: 'Take meeting notes from a chat, and offer them when a call app opens the mic.',
  },
  {
    key: 'experimentalComputerUse',
    label: 'Computer use',
    description:
      "Lets agents use each host's apps, screen, mouse and keyboard, set per host on the Computer use page.",
  },
  {
    key: 'experimentalPhoneControl',
    label: 'Phone control',
    description: 'Lets a chat press the linked phone’s media keys.',
  },
  {
    key: 'experimentalDictation',
    label: 'Phone dictation',
    description: 'The microphone button in the phone composer.',
  },
  {
    key: 'experimentalHooks',
    label: 'Hooks',
    description: 'The Hooks settings page: scripts that run when things happen in a chat.',
  },
  {
    key: 'experimentalInbox',
    label: 'Inbox',
    description: 'Every chat and decision waiting on you, on one page.',
  },
  {
    key: 'experimentalTasks',
    label: 'Tasks',
    description: 'Group chats under your own areas and tasks, and tick tasks off.',
  },
  {
    key: 'experimentalScreens',
    label: 'Screens and TV',
    description: 'Screens and TVs on the Devices page, and the tools an agent uses to drive them.',
  },
  {
    key: 'experimentalViews',
    label: 'Views',
    description:
      'Lasting screens an agent keeps current beside a chat, where you mark each item yes, no or with a note.',
  },
  {
    key: 'experimentalReadAloud',
    label: 'Read aloud',
    description: 'Hear a message, or every new reply, in a voice you choose.',
    setup: 'voice',
  },
] as const satisfies readonly {
  key: keyof SharedSettings;
  label: string;
  description: string;
  /** What has to be chosen to turn it on: the choice opens, and saving it turns the feature on. */
  setup?: 'voice';
}[];
export type ExperimentalFeatureKey = (typeof EXPERIMENTAL_FEATURES)[number]['key'];

export const DEFAULT_SHARED_SETTINGS: SharedSettings = {
  experimentalTerminal: false,
  experimentalEditor: false,
  experimentalManager: false,
  experimentalBatch: false,
  experimentalCalls: false,
  experimentalMeetings: false,
  experimentalComputerUse: false,
  experimentalPhoneControl: false,
  experimentalDictation: false,
  experimentalHooks: false,
  experimentalInbox: false,
  experimentalTasks: false,
  experimentalScreens: false,
  experimentalViews: false,
  experimentalReadAloud: false,
  introDismissed: false,
  guideStepsDismissed: [],
  agentIdentity: {
    enabled: false,
    name: 'Patch',
    description: 'User-directed AI agent browsing on behalf of one person.',
    operator: '',
    contact: '',
  },
  sensitiveActions: 'ask',
  agentAccess: DEFAULT_AGENT_ACCESS,
  permissionModes: {},
  outsideContent: 'ask',
  agentsControlChats: false,
  managerWake: 'off',
  managerWakeIntervalMinutes: 30,
  voiceAppAddress: '',
  managerContextWindow: 80,
  meetingAnalysisModel: DEFAULT_MEETING_MODEL,
  meetingCleanupModel: DEFAULT_MEETING_MODEL,
  meetingTranscriptionModel: '',
  meetingAnalyseSeconds: DEFAULT_MEETING_SETTINGS.analyseSeconds,
  meetingResearchModel: DEFAULT_MEETING_MODEL,
  meetingResearchSeconds: DEFAULT_MEETING_RESEARCH_SECONDS,
  watchCheckInMinutes: DEFAULT_WATCH_CHECK_IN_MINUTES,
  goalModel: DEFAULT_GOAL_MODEL,
  timezone: '',
  addressWord: 'patch',
  reach: 'notify',
  sendToPhoneAfter: '1m',
  deviceNotifications: {},
  // Chats and jobs alike do real work, so the out-of-the-box choice is the
  // strongest model rather than the cheapest.
  defaultModel: 'claude-opus-5',
  jobDefaultModel: 'claude-opus-5',
  // Research and hoovering children do not need the parent's strongest model.
  agentDefaultModel: 'claude-sonnet-5-5',
  // A chat an agent starts is usually a watcher or a side job, not the user's own work.
  spawnDefaultModel: 'claude-sonnet-5-5',
  specialThreadModel: 'claude-sonnet-5',
  rotationEnabled: true,
  rotationTime: '02:00',
  suppressProviderSwitchWarning: false,
  providerContextVerbosity: 'summary',
  voiceConfig: {
    speechToText: 'groq',
    dictation: { phone: 'device', computer: 'whisper', tidy: false },
    meeting: 'local',
  },
  callMode: DEFAULT_CALL_MODE,
  voiceAgent: DEFAULT_VOICE_AGENT,
  voiceTones: {},
  videoSharpness: DEFAULT_VIDEO_SHARPNESS,
  callCostWarnUsd: DEFAULT_CALL_COST_WARN_USD,
  callCostAutoStop: false,
  callCostAutoStopUsd: DEFAULT_CALL_COST_AUTO_STOP_USD,
  voiceStartMessages: DEFAULT_VOICE_START_MESSAGES,
  voiceProfiles: [],
  voiceMatchThreshold: VOICE_MATCH_THRESHOLD,
  voiceTrustedDevices: [],
  dictationPauseSeconds: 10,
  dictationTurnDetection: true,
  shareAppVersions: false,
  permissionModeDefault: 'auto',
  providerSettings: {},
  cleanupPeriodDays: 30,
  archivedSessionHistoryDays: 0,
  autoJobs: { ...DEFAULT_AUTO_JOBS },
  snoozeMorningHour: 9,
  snoozeEveningHour: 17,
  // On: a chat that hits a limit waits for the reset rather than being
  // silently abandoned mid-task.
  limitBehaviour: DEFAULT_LIMIT_BEHAVIOUR,
  autoUpdateHosts: true,
  syncPosition: true,
  filePins: {},
  favouriteFiles: {},
  questionExpiry: true,
  questionExpirySeconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
  promptOverrides: {},
  smallJobModels: [...DEFAULT_SMALL_JOB_MODELS],
  harnessSkills: null,
  harnessMemoryEnabled: false,
  harnessMcpServers: [],
  patchMcpEnabled: true,
  voiceToolGroupsOff: [],
  agentToolGroupsOff: [],
  claudeSettingsJson: '',
  accountStrategy: { claude: 'priority', codex: 'priority' },
  backgroundAccount: BACKGROUND_ACCOUNT_AUTO,
  folderAccounts: [],
  agentsCanCall: true,
  agentCallAutoAnswer: false,
  pauseWhenQuietMinutes: 0,
  callSoundVolume: CALL_SOUND_VOLUME_DEFAULT,
  handsFreeFollowUpSeconds: 30,
};

/**
 * One Claude credential as the server stores and a host receives it. The
 * organisation is the identity of the pool of credit behind it (spec/10 § ONE
 * ROW IS ONE CLAUDE ACCOUNT).
 */
export const ClaudeCredential = z
  .object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.number().optional(),
    email: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
  })
  .strict();
export type ClaudeCredential = z.infer<typeof ClaudeCredential>;

/**
 * Where a Bedrock account's requests run: Claude Code's cross-region inference
 * prefix (`ANTHROPIC_BEDROCK_REGION_PREFIX`). `auto` leaves it to Claude Code,
 * which derives it from the region.
 */
export const BedrockRegionPrefix = z.enum(['auto', 'us', 'eu', 'apac', 'jp', 'au', 'global']);
export type BedrockRegionPrefix = z.infer<typeof BedrockRegionPrefix>;

/**
 * A Claude on Amazon Bedrock account (spec/10 § Backend credentials): an AWS
 * profile on one host. Patch holds no AWS secret. `spentUsd` is the estimated
 * spend in `spentMonth` (`YYYY-MM`, UTC), kept by the server from each
 * `host.account_spend`; a month other than the current one reads as 0.
 */
export const ClaudeBedrock = z
  .object({
    hostId: z.string().min(1),
    awsProfile: z.string().min(1),
    awsRegion: z.string().min(1),
    regionPrefix: BedrockRegionPrefix,
    monthlyCapUsd: z.number().positive(),
    spentUsd: z.number().nonnegative(),
    spentMonth: z.string().regex(/^\d{4}-\d{2}$/),
    /**
     * The `spendId`s of `host.account_spend` frames already in `spentUsd`,
     * newest last, at most `BEDROCK_SPEND_IDS_KEPT`, cleared when the month
     * turns. A host subtracts none of these from the spend it still owes, and
     * the server adds none of them twice. Server-maintained; absent = none.
     */
    spendIds: z.array(z.string().min(1)).optional(),
  })
  .strict();
/** How many applied spend ids a Bedrock account keeps (`ClaudeBedrock.spendIds`). */
export const BEDROCK_SPEND_IDS_KEPT = 500;
export type ClaudeBedrock = z.infer<typeof ClaudeBedrock>;

export const SharedClaudeAccount = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    /** `null` = disconnected: the row stays, nothing resolves against it. Always `null` for Bedrock. */
    credential: ClaudeCredential.nullable(),
    /**
     * Whether the account is in the order at all (spec/10 § Choosing an
     * account). Off: it runs only for a chat locked to it, or as the named
     * `backgroundAccount`. Absent reads as on.
     */
    auto: z.boolean().optional(),
    /** Set for a Claude on Amazon Bedrock account, which has no credential. */
    bedrock: ClaudeBedrock.optional(),
  })
  .strict();
export type SharedClaudeAccount = z.infer<typeof SharedClaudeAccount>;

export const SharedCodexAccount = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    kind: z.enum(['chatgpt', 'apiKey']),
    email: z.string().min(1).optional(),
    /** The pool of credit behind the login, for refusing a duplicate. */
    identity: z.string().min(1).optional(),
    /** Codex's own `auth.json` for this login, or `null` when disconnected. */
    authJson: z.string().min(1).nullable(),
    /** In the order (spec/10 § Choosing an account). Absent reads as on. */
    auto: z.boolean().optional(),
  })
  .strict();
export type SharedCodexAccount = z.infer<typeof SharedCodexAccount>;

/**
 * One ACP agent's account (spec/10 § Backend credentials): an API key the
 * server holds encrypted and hands to every host, passed to the agent in its
 * `apiKeyEnv`. An agent's turns use the first account held for it.
 */
export const SharedAcpAccount = z
  .object({
    id: z.string().min(1),
    /** The ACP agent (`AcpAgentConfig.id`) this account signs in. */
    agentId: z.string().min(1),
    label: z.string().min(1),
    apiKey: z.string().min(1),
    /** In the order (spec/10 § Choosing an account). Absent reads as on. */
    auto: z.boolean().optional(),
  })
  .strict();
export type SharedAcpAccount = z.infer<typeof SharedAcpAccount>;

/**
 * The OAuth sign-in Patch holds for one remote MCP server (Settings → MCP),
 * keyed by the server's URL so every host that lists that URL shares it. The
 * server runs the sign-in and renews the token; a host only reads
 * `accessToken` and sends it as a bearer token.
 */
export const McpOAuthCredential = z
  .object({
    /** The server that issued the token, for renewing it. */
    authorizationServerUrl: z.string().url(),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1).optional(),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    /** Epoch ms the access token stops working; absent when the server stated none. */
    expiresAt: z.number().optional(),
  })
  .strict();
export type McpOAuthCredential = z.infer<typeof McpOAuthCredential>;

/** Every host credential shared by the account, in order. Server-owned keys are never in this shape. */
export const SharedSecrets = z
  .object({
    claude: z.array(SharedClaudeAccount),
    codex: z.array(SharedCodexAccount),
    providerKeys: z
      .object({
        gemini: z.string().min(1).optional(),
        openai: z.string().min(1).optional(),
        elevenlabs: z.string().min(1).optional(),
        groq: z.string().min(1).optional(),
        deepgram: z.string().min(1).optional(),
        deepinfra: z.string().min(1).optional(),
        cartesia: z.string().min(1).optional(),
        googlecloud: z.string().min(1).optional(),
        assemblyai: z.string().min(1).optional(),
        anthropic: z.string().min(1).optional(),
      })
      .strict(),
    /**
     * The Anthropic workspace that requests with an organisation-level key
     * (one not created inside a workspace) are made in, sent as
     * `anthropic-workspace-id`. Absent when unset.
     */
    anthropicWorkspaceId: z.string().regex(ANTHROPIC_WORKSPACE_ID).optional(),
    /**
     * Each model endpoint's key, by endpoint id (`modelEndpoints.ts`). Absent
     * when no endpoint has one, so a snapshot without keys is unchanged.
     */
    endpointKeys: z.record(z.string().regex(MODEL_ENDPOINT_ID), z.string().min(1)).optional(),
    /**
     * ACP agents' accounts, in order. Absent when there are none, so a
     * snapshot without any is unchanged.
     */
    acp: z.array(SharedAcpAccount).optional(),
    /** MCP servers signed in to by OAuth, by server URL. Absent when none is. */
    mcpOAuth: z.record(z.string().url(), McpOAuthCredential).optional(),
    /** The bearer token of an MCP server that takes one, by server URL. Absent when none has. */
    mcpTokens: z.record(z.string().url(), z.string().min(1)).optional(),
  })
  .strict();
export type SharedSecrets = z.infer<typeof SharedSecrets>;
export const EMPTY_SHARED_SECRETS: SharedSecrets = { claude: [], codex: [], providerKeys: {} };

/**
 * One rate-limit window's state, as last reported by the SDK's
 * `rate_limit_event` for this backend (spec/10 § Surface in Settings — Usage).
 * `resetsAt` is ms-epoch; absent when the SDK hasn't said when this window
 * clears.
 */
export const RateLimitWindow = z
  .object({
    status: z.enum(['allowed', 'allowed_warning', 'rejected']),
    utilization: z.number().min(0).max(1).optional(),
    resetsAt: z.number().optional(),
    /**
     * When the host estimates this window will run out at its current burn rate
     * (ms-epoch). Absent when there is no burn to extrapolate or the window
     * resets first.
     */
    /**
     * Why this window is refusing, in Anthropic's own words, when it says.
     * `org_level_disabled_until` on the overage window means extra usage is
     * not enabled on the account — nothing has been overspent, there was
     * never anything to spill into. Extra usage is a paid add-on, so an
     * account that never took it out reports this for ever: it is a steady
     * state, not a fault, and must not read as blocked anywhere.
     */
    disabledReason: z.string().min(1).optional(),
  })
  .strict();
export type RateLimitWindow = z.infer<typeof RateLimitWindow>;

/**
 * An account's usage windows with when they were read: the 5-hour session, the
 * 7-day week and the extra-usage overage pool the other two spill into.
 * `overage` is reported on its own because its refusal is a different fact
 * from a spent session. `at` (ms-epoch) lets a surface tell a live figure from
 * one left over from the turn that got blocked.
 */
export const AccountUsage = z
  .object({
    session: RateLimitWindow.optional(),
    week: RateLimitWindow.optional(),
    overage: RateLimitWindow.optional(),
    at: z.number().optional(),
  })
  .strict();
export type AccountUsage = z.infer<typeof AccountUsage>;

/** What a surface may know of the secrets: never a value. */
export const SharedSecretsSummary = z
  .object({
    claude: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          connected: z.boolean(),
          /** `apiKey` for an Anthropic API key; absent for a sign-in. */
          kind: z.literal('apiKey').optional(),
          email: z.string().min(1).optional(),
          organizationId: z.string().min(1).optional(),
          /** The account's one state, derived by the server (spec/10 § Account states). */
          state: AccountState.optional(),
          /** What is left in each window, as last read; absent before the first reading. */
          usage: AccountUsage.optional(),
          /** In the order (spec/10 § Choosing an account). Absent reads as on. */
          auto: z.boolean().optional(),
          /** A Claude on Amazon Bedrock account: where it runs and its spend. */
          bedrock: ClaudeBedrock.optional(),
        })
        .strict(),
    ),
    codex: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          kind: z.enum(['chatgpt', 'apiKey']),
          connected: z.boolean(),
          email: z.string().min(1).optional(),
          /** The account's one state, derived by the server (spec/10 § Account states). */
          state: AccountState.optional(),
          /** What is left in each window, as last read; absent before the first reading. */
          usage: AccountUsage.optional(),
          /** In the order (spec/10 § Choosing an account). Absent reads as on. */
          auto: z.boolean().optional(),
        })
        .strict(),
    ),
    providerKeys: z.array(
      z
        .object({
          id: ProviderKeyId,
          set: z.boolean(),
          last4: z.string().min(1).max(4).optional(),
          /** Anthropic only: the workspace set for an organisation-level key. Not a secret. */
          workspaceId: z.string().regex(ANTHROPIC_WORKSPACE_ID).optional(),
          /** Latest live check of the saved key; absent until one has run. */
          check: ProviderKeyCheck.optional(),
        })
        .strict(),
    ),
    /** ACP agents' accounts, never the key. */
    acp: z
      .array(
        z
          .object({
            id: z.string().min(1),
            agentId: z.string().min(1),
            label: z.string().min(1),
            last4: z.string().min(1).max(4).optional(),
            /** The account's one state, derived by the server (spec/10 § Account states). */
            state: AccountState.optional(),
            /** In the order (spec/10 § Choosing an account). Absent reads as on. */
            auto: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    /** The model endpoints that have a key saved, never the key. */
    endpointKeys: z
      .array(
        z
          .object({
            id: z.string().min(1),
            /** Absent for a key too short for its last four to stay private. */
            last4: z.string().min(1).max(4).optional(),
          })
          .strict(),
      )
      .optional(),
    /** The MCP servers signed in to, by URL, never a token. */
    mcpOAuth: z
      .array(
        z
          .object({
            url: z.string().url(),
            /** Epoch ms the access token stops working, when stated. */
            expiresAt: z.number().optional(),
            /** The server renews the token itself; set when the last renewal failed. */
            error: z.string().min(1).optional(),
          })
          .strict(),
      )
      .optional(),
    /** The URLs of the MCP servers that have a token saved, never the token. */
    mcpTokens: z.array(z.string().url()).optional(),
  })
  .strict();
export type SharedSecretsSummary = z.infer<typeof SharedSecretsSummary>;

/** One account a chat can run on or be locked to, whichever provider it is for. */
export interface LockableAccount {
  id: string;
  label: string;
  connected: boolean;
  email?: string | undefined;
  kind?: 'chatgpt' | 'apiKey' | undefined;
  state?: AccountState | undefined;
  auto?: boolean | undefined;
  bedrock?: ClaudeBedrock | undefined;
}

/**
 * The accounts a chat on `model` can run on, in their order (spec/10 §
 * Choosing an account): its provider's shared list, or for an ACP agent that
 * agent's own accounts. Empty for a model with no accounts. Every surface's
 * account picker reads this, so a chat on any provider can be locked the same way.
 * A Bedrock account runs on one host only, so it is listed only when `hostId`
 * (the chat's host) is that host.
 */
export function lockableAccounts(
  secrets: Partial<Pick<SharedSecretsSummary, 'claude' | 'codex' | 'acp'>> | undefined,
  model: string | null | undefined,
  hostId?: string | null | undefined,
): LockableAccount[] {
  if (!secrets) return [];
  const acp = parseAcpModel(model);
  if (acp) {
    return (secrets.acp ?? [])
      .filter((a) => a.agentId === acp.agentId)
      .map((a) => ({
        id: a.id,
        label: a.label,
        connected: true,
        kind: 'apiKey' as const,
        ...(a.state ? { state: a.state } : {}),
      }));
  }
  const key = accountsKeyForModel(model);
  if (key === null) return [];
  const held: LockableAccount[] = [...(secrets[key] ?? [])];
  return held.filter((a) => a.bedrock === undefined || a.bedrock.hostId === hostId);
}

/**
 * What a host is told about the account's credentials from protocol 21: which
 * exist, never a value (spec/10 § Credentials on a host). `rev` changes when the
 * secret behind it does.
 */
export const HeldCredentials = z
  .object({
    claude: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          connected: z.boolean(),
          /** An Anthropic API key, which bills dollars and has no usage windows. */
          apiKey: z.boolean(),
          organizationId: z.string().min(1).optional(),
          email: z.string().min(1).optional(),
          rev: z.string().optional(),
          auto: z.boolean().optional(),
          bedrock: ClaudeBedrock.optional(),
        })
        .strict(),
    ),
    codex: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          kind: z.enum(['chatgpt', 'apiKey']),
          email: z.string().min(1).optional(),
          identity: z.string().min(1).optional(),
          connected: z.boolean(),
          rev: z.string().optional(),
          auto: z.boolean().optional(),
        })
        .strict(),
    ),
    acp: z
      .array(
        z
          .object({
            id: z.string().min(1),
            agentId: z.string().min(1),
            label: z.string().min(1),
            rev: z.string(),
            auto: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    providerKeys: z.array(z.object({ id: z.string().min(1), rev: z.string() }).strict()),
    anthropicWorkspaceId: z.string().regex(ANTHROPIC_WORKSPACE_ID).optional(),
    endpointKeys: z.array(z.object({ id: z.string().min(1), rev: z.string() }).strict()).optional(),
    /** MCP servers with a saved token or sign-in, by URL. */
    /** The shared Claude Code settings have an `env` block, not sent with them. */
    claudeEnv: z.object({ rev: z.string() }).strict().optional(),
    mcp: z
      .array(
        z.object({ urlDigest: z.string().min(1), rev: z.string(), token: z.boolean() }).strict(),
      )
      .optional(),
  })
  .strict();
export type HeldCredentials = z.infer<typeof HeldCredentials>;

export const CredentialKind = z.enum([
  'claude',
  'codex',
  'acp',
  'providerKey',
  'endpointKey',
  'mcp',
  /** A whole MCP server definition (command, arguments, environment, address), by name. */
  'mcpServer',
  /** The `env` block of the shared Claude Code settings. */
  'claudeEnv',
]);
export type CredentialKind = z.infer<typeof CredentialKind>;

/** Host → server: the one credential about to be used (spec/10 § Credentials on a host). */
export const CredentialRequestEvent = z
  .object({
    type: z.literal('credential.request'),
    requestId: z.string().min(1),
    hostId: z.string().min(1),
    kind: CredentialKind,
    /** The account, provider key or endpoint id, or the MCP server's URL. */
    id: z.string().min(1),
    /** What it is for, for the server's log. */
    purpose: z.string().min(1).max(80),
    chatId: z.string().min(1).optional(),
    /** The provider refused the access token the host was given. */
    renew: z.boolean().optional(),
  })
  .strict();
export type CredentialRequestEvent = z.infer<typeof CredentialRequestEvent>;

export const CredentialResponseEvent = z
  .object({
    type: z.literal('credential.response'),
    requestId: z.string().min(1),
    /** The secret; absent when `error` says why there is none. */
    value: z.string().min(1).optional(),
    chatgptAccountId: z.string().min(1).optional(),
    error: z.string().min(1).optional(),
  })
  .strict();
export type CredentialResponseEvent = z.infer<typeof CredentialResponseEvent>;

/** Host → server: read these Claude accounts' usage now (the host holds no token to). */
export const CredentialUsageProbeEvent = z
  .object({
    type: z.literal('credential.usage_probe'),
    hostId: z.string().min(1),
    accountId: z.string().min(1).optional(),
  })
  .strict();
export type CredentialUsageProbeEvent = z.infer<typeof CredentialUsageProbeEvent>;

/** Server → host: a usage reading the server took, which the host chooses accounts by. */
export const CredentialUsageReadingEvent = z
  .object({
    type: z.literal('credential.usage_reading'),
    hostId: z.string().min(1),
    accountId: z.string().min(1),
    /** A `ClaudeUsageReading` (`@patch/auth`). */
    reading: z
      .object({
        windows: z.record(z.string(), z.unknown()),
        blocked: z.boolean(),
        at: z.number(),
        organizationId: z.string().optional(),
      })
      .passthrough(),
  })
  .strict();
export type CredentialUsageReadingEvent = z.infer<typeof CredentialUsageReadingEvent>;

/** Server → host: every shared setting (spec/03 § Settings). */
export const SettingsSnapshotEvent = z
  .object({
    type: z.literal('settings.snapshot'),
    hostId: z.string().min(1),
    version: z.number().int().nonnegative(),
    settings: SharedSettings,
    /**
     * Every credential, to a host below protocol 21. A later host is sent it
     * empty and reads `held`; it stays required while an older host is served.
     */
    secrets: SharedSecrets,
    /** Which credentials exist, to a host on protocol 21 or later. */
    held: HeldCredentials.optional(),
    /**
     * Claude accounts in the shared settings that this host is not sent: Amazon
     * Bedrock accounts on another host. Id and label only. A chat locked to one
     * is refused here rather than run on this host's accounts (spec/10 §
     * Choosing an account). Absent when there are none.
     */
    claudeHeldElsewhere: z
      .array(z.object({ id: z.string().min(1), label: z.string() }).strict())
      .optional(),
  })
  .strict();
export type SettingsSnapshotEvent = z.infer<typeof SettingsSnapshotEvent>;

/** Host → server: the version this host now runs on, or why it could not. */
export const SettingsAppliedEvent = z
  .object({
    type: z.literal('settings.applied'),
    hostId: z.string().min(1),
    version: z.number().int().nonnegative(),
    error: z.string().min(1).optional(),
  })
  .strict();
export type SettingsAppliedEvent = z.infer<typeof SettingsAppliedEvent>;

export const HostSettingsState = z
  .object({
    hostId: z.string().min(1),
    /** Absent until the host has answered any snapshot. */
    appliedVersion: z.number().int().nonnegative().optional(),
    error: z.string().min(1).optional(),
  })
  .strict();
export type HostSettingsState = z.infer<typeof HostSettingsState>;

/** Server → surfaces: the shared settings as a surface may see them. */
export const SettingsChangedEvent = z
  .object({
    type: z.literal('settings.changed'),
    version: z.number().int().nonnegative(),
    settings: SharedSettings,
    secrets: SharedSecretsSummary,
    hosts: z.array(HostSettingsState),
    /** Why the stored accounts and keys cannot be read, and how to fix it. */
    problem: z.string().min(1).optional(),
  })
  .strict();
export type SettingsChangedEvent = z.infer<typeof SettingsChangedEvent>;

/** Server → surfaces: the agent-notification log changed (spec/09 § bell). Surfaces refetch. */
export const NotificationsChangedEvent = z
  .object({
    type: z.literal('notifications.changed'),
    unread: z.number().int().nonnegative(),
  })
  .strict();
export type NotificationsChangedEvent = z.infer<typeof NotificationsChangedEvent>;

/** A timer or alarm Patch is keeping (spec/16 § Timers and alarms). */
export const Timer = z
  .object({
    id: z.string().min(1),
    /** What the user called it ("pasta"); empty when they did not. */
    label: z.string(),
    kind: z.enum(['timer', 'alarm']),
    /** Wall-clock ms when it goes off. Meaningless while `paused`: read `leftMs`. */
    endsAt: z.number().int(),
    /** Ms the timer was set for, so a display can draw how much is left. */
    totalMs: z.number().int().positive(),
    /** `running` until it goes off; `paused` holds its time; `ringing` until someone stops it. */
    state: z.enum(['running', 'paused', 'ringing']),
    /** Ms left while `paused`; absent otherwise. */
    leftMs: z.number().int().positive().optional(),
    /** The voice device that set it; it rings there first. Absent when set from an app or an agent. */
    deviceId: z.string().min(1).optional(),
  })
  .strict();
export type Timer = z.infer<typeof Timer>;

/** Host → server: a timer tool's action, from the voice or from a chat's agent. The server owns the state. */
export const TimersRequestEvent = z
  .object({
    type: z.literal('timers.request'),
    requestId: z.string().min(1),
    action: z.enum(['set', 'update', 'cancel', 'list']),
    /** The device the conversation is on, when it is one. */
    deviceId: z.string().min(1).optional(),
    /** `set`: its name. `update`: rename it to this. */
    label: z.string().optional(),
    /** `set`: how long from now. */
    seconds: z.number().positive().optional(),
    /** `set`: an alarm for this wall-clock time, ms since epoch. */
    at: z.number().int().optional(),
    /** `update` / `cancel`: which timer, by id or label. Empty picks the only one. */
    timer: z.string().optional(),
    /** `update`: replace the time left with this many seconds from now. */
    setSeconds: z.number().positive().optional(),
    /** `update`: add (or, negative, take off) this many seconds. */
    addSeconds: z.number().optional(),
    /** `update`: true pauses, false resumes. */
    paused: z.boolean().optional(),
  })
  .strict();
export type TimersRequestEvent = z.infer<typeof TimersRequestEvent>;
/** A timer action before it is addressed: what a voice or an agent tool asks for. */
export type TimerRequest = Omit<TimersRequestEvent, 'type' | 'requestId'>;

/** Server → host: the outcome, in words to say or show. `ok: false` is a refusal to report. */
export const TimersResponseEvent = z
  .object({
    type: z.literal('timers.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    message: z.string(),
  })
  .strict();
export type TimersResponseEvent = z.infer<typeof TimersResponseEvent>;

/** Server → surfaces: the timers changed (one set, changed, rang, stopped). Carries every live timer. */
export const TimersChangedEvent = z
  .object({
    type: z.literal('timers.changed'),
    timers: z.array(Timer),
  })
  .strict();
export type TimersChangedEvent = z.infer<typeof TimersChangedEvent>;

/**
 * Server → surfaces: `count` chats moved between sections (spec/04 § Section
 * change hints), by any route: an action here, one on another surface, a host
 * report, a snooze. Rows are not sent; a surface refetches what it has open
 * (its section list, its counts).
 */
export const ChatsMovedEvent = z
  .object({
    type: z.literal('chats.moved'),
    count: z.number().int().positive(),
  })
  .strict();
export type ChatsMovedEvent = z.infer<typeof ChatsMovedEvent>;

/** The most HTML a page on a screen may hold, in characters. */
export const SCREEN_PAGE_MAX_CHARS = 1_000_000;
/** How many pages one screen shows at once (each is a tab). */
export const SCREEN_MAX_PAGES = 8;

/** One page on a screen: a box the agent fills with its own HTML. */
export const ScreenPage = z
  .object({
    id: z.string().min(1),
    /** The tab's name. */
    title: z.string().min(1).max(60),
    html: z.string().max(SCREEN_PAGE_MAX_CHARS),
    /** True: the page owns the whole screen, with no frame around it. */
    fullscreen: z.boolean(),
  })
  .strict();
export type ScreenPage = z.infer<typeof ScreenPage>;

/** The most characters in a glance card's text and detail. */
export const CARD_TEXT_MAX_CHARS = 120;
export const CARD_DETAIL_MAX_CHARS = 300;
/** How many glance cards Patch holds at once. */
export const CARD_MAX = 20;

/**
 * A glance card (spec/16 § Glance cards): a small note an agent or a scheduled
 * job puts on idle screens ("Bins out tonight"). It belongs to the account,
 * not to a screen: dismissing it anywhere dismisses it everywhere.
 */
export const GlanceCard = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1).max(CARD_TEXT_MAX_CHARS),
    detail: z.string().max(CARD_DETAIL_MAX_CHARS).optional(),
    /** Epoch ms after which the server drops it. Absent: it stays until dismissed. */
    until: z.number().optional(),
    /** The screens it is for (ids). Absent: every screen. */
    screens: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type GlanceCard = z.infer<typeof GlanceCard>;

/** Host → server: a screen tool's action, from the voice or from a chat's agent. The server owns the state. */
export const ScreensRequestEvent = z
  .object({
    type: z.literal('screens.request'),
    requestId: z.string().min(1),
    action: z.enum([
      'list',
      'show',
      'update',
      'remove',
      'show_card',
      'list_cards',
      'dismiss_card',
      'tv_status',
      'tv_open',
      'tv_control',
      'tv_show',
      'tv_limits',
    ]),
    /** Which screen, by name or id. Empty picks the only one. For the `tv_*` actions: which TV. */
    screen: z.string().optional(),
    /** `tv_open`: an app by name, or a link. */
    target: z.string().optional(),
    /** `tv_control`: what to do. */
    command: z.enum(['play', 'pause', 'seek', 'volume', 'standby', 'wake']).optional(),
    /** `tv_control`: seconds from the start for `seek`; 0 to 100 for `volume`. */
    value: z.number().optional(),
    /** `tv_limits`: the new bedtime, as `HH:MM`. Neither: read it. */
    bedtimeStart: z.string().optional(),
    bedtimeEnd: z.string().optional(),
    /** `tv_show`: a note, drawn as a plain page (give this or `html`). */
    note: z.string().optional(),
    /** `update` / `remove`: which page, by id or title. Empty picks the only one on that screen. */
    page: z.string().optional(),
    /** `show`: the tab's name. `update`: rename it to this. */
    title: z.string().optional(),
    /** `show` / `update`: the page, as HTML. */
    html: z.string().optional(),
    /** `show` / `update`: draw it with no frame, filling the screen. */
    fullscreen: z.boolean().optional(),
    /** `show_card`: the card's text. */
    text: z.string().optional(),
    /** `show_card`: a short line under the text. */
    detail: z.string().optional(),
    /** `show_card`: epoch ms after which the card goes by itself. */
    until: z.number().optional(),
    /** `show_card`: the screens it is for, by name or id. Absent: every screen. */
    screens: z.array(z.string()).optional(),
    /** `dismiss_card`: which card, by id or text. Empty picks the only one. */
    card: z.string().optional(),
  })
  .strict();
export type ScreensRequestEvent = z.infer<typeof ScreensRequestEvent>;
/** A screen action before it is addressed: what a voice or an agent tool asks for. */
export type ScreenRequest = Omit<ScreensRequestEvent, 'type' | 'requestId'>;

/** Server → host: the outcome, in words to say or show. `ok: false` is a refusal to report. */
export const ScreensResponseEvent = z
  .object({
    type: z.literal('screens.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    message: z.string(),
  })
  .strict();
export type ScreensResponseEvent = z.infer<typeof ScreensResponseEvent>;

/** Server → surfaces: the glance cards now held (in the greeting and after each change). */
export const CardsChangedEvent = z
  .object({
    type: z.literal('cards.changed'),
    cards: z.array(GlanceCard),
  })
  .strict();
export type CardsChangedEvent = z.infer<typeof CardsChangedEvent>;

/** Host → server: a credential this host refreshed while running a turn. */
export const SettingsSecretUpdateEvent = z
  .object({
    type: z.literal('settings.secret_update'),
    hostId: z.string().min(1),
    update: z.discriminatedUnion('backendId', [
      z
        .object({
          backendId: z.literal('claude-code'),
          accountId: z.string().min(1),
          credential: ClaudeCredential,
        })
        .strict(),
      z
        .object({
          backendId: z.literal('codex'),
          accountId: z.string().min(1),
          authJson: z.string().min(1),
          email: z.string().min(1).optional(),
        })
        .strict(),
    ]),
  })
  .strict();
export type SettingsSecretUpdateEvent = z.infer<typeof SettingsSecretUpdateEvent>;

/**
 * Host → server: a ChatGPT sign-in run on this host (`host.backend_add_account`)
 * completed. The login is the account's, not the host's, so it goes to the
 * server to be stored as a shared Codex account.
 */
export const SettingsAccountSignedInEvent = z
  .object({
    type: z.literal('settings.account_signed_in'),
    hostId: z.string().min(1),
    requestId: z.string().min(1),
    account: SharedCodexAccount,
  })
  .strict();
export type SettingsAccountSignedInEvent = z.infer<typeof SettingsAccountSignedInEvent>;

/** One AWS profile a host has (`HostInfoEvent.awsProfiles`). */
export const AwsProfileInfo = z
  .object({ name: z.string().min(1), region: z.string().min(1).optional() })
  .strict();
export type AwsProfileInfo = z.infer<typeof AwsProfileInfo>;

/**
 * A host's self-description (spec/03 § Session events → `host.host`,
 * spec/02 § Host identity). Emitted by the host on connect and whenever any
 * field changes; the server caches the last report per host and replays it in
 * the `auth.ok` greeting so a surface renders the full host list immediately.
 */
export const HostInfoEvent = z
  .object({
    type: z.literal('host.host'),
    ...hostIdField,
    /** User-editable label, defaulted from the host's hostname. */
    hostName: z.string().min(1),
    platform: z.string().min(1),
    arch: z.string().min(1),
    hostVersion: z.string().min(1),
    /**
     * The source commit and build instant stamped into this host's artifact
     * (spec/11 § Version reporting: "the host carries the same three stamped
     * into its artifact and reports them on `host.host`"). Optional because a
     * host run from a source checkout has no build stamp — an installed
     * artifact always carries both, and version reporting needs all three to
     * show drift between hosts.
     */
    gitSha: z.string().min(1).optional(),
    builtAt: z.string().min(1).optional(),
    /** The folders whose own settings, hooks, skills and instructions load here, as the host lists them (spec/04 § Folder trust). Absent from a host that does not report them. */
    trustedFolders: z.array(z.string().min(1)).optional(),
    /** A newer host build is published for this host's os/arch. */
    updateAvailable: z.boolean(),
    /** A newer build is published but this host's artifact is still being built; it applies on its own when it lands. */
    updatePending: z.boolean().optional(),
    /** The last update attempt was refused; the words to show (e.g. the disk is full). Absent once an attempt is not refused. */
    updateRefused: z.string().optional(),
    /** An update is ready and waits for the last open voice call to end; it installs the moment that call does. */
    updateWaitingForCalls: z.boolean().optional(),
    /** The update record's projection; the fields above are derived from it. */
    update: HostUpdateStatus.optional(),
    /** The server's verdict on this host's version, stamped by the server on every relay and replay; a host never sends it. */
    compat: CompatVerdict.optional(),
    /** This host can take a call from another host and let one go (spec/07 § Switching a call's chat). */
    callMoves: z.boolean().optional(),
    /** Screen control's mode on this host. Absent from a host before protocol 34, which counts as on (spec/10 § Device check). */
    screenMode: ScreenMode.optional(),
    /** The PATH chats run with: resolving, resolved, or why it could not be read. */
    userEnv: UserEnvState.optional(),
    /** Whether the agent sandbox works on this host. */
    sandbox: SandboxState.optional(),
    /** Applies to NEW chats on this host (spec/02 § Permission mode). */
    permissionModeDefault: PermissionMode,
    /**
     * The model a spawn that names none runs on — the ACCOUNT's `defaultModel`,
     * mirrored down to this host so a spawn started ON the host (`patch chats
     * new`, `patch_spawn`) resolves the same model a spawn from a surface does.
     *
     * This replaced `lastUsedModel`, which was derived rather than chosen: it
     * took the model of whatever chat last ran here, so one throwaway
     * cheap-model chat silently moved every later model-less spawn — every
     * unattended job included — onto it, and it stayed there. A default has to
     * be a decision someone made, in one place, not a trailing edge.
     *
     * ABSENT until the account default has reached this host. A spawn naming no
     * model on a host with none is an error saying so, never a guess.
     */
    defaultModel: z.string().min(1).optional(),
    /**
     * A salted hash of the OS's id for the machine this host runs on, so the server
     * can tell which host shares its machine. Absent from a machine whose id cannot
     * be read, which is never taken to match.
     */
    machineId: z.string().optional(),
    backends: z.array(HostBackend),
    components: z.array(HostComponent),
    /**
     * Currently selected Kokoro TTS voice for this host (spec/07 § Kokoro).
     * One of the standard Kokoro v1 voice identifiers. Absent when Kokoro is
     * not installed or the voice has never been set.
     */
    kokoroVoice: z.string().min(1).optional(),
    /** The speech engine and voices this host is using (`host.settings`). */
    ttsBackend: TtsBackendId.optional(),
    /** Ms to first audio on this host's latest Kokoro synthesis; Settings warns when it is too slow for live calls. */
    kokoroFirstChunkMs: z.number().int().nonnegative().optional(),
    elevenLabsVoice: z.string().min(1).optional(),
    openaiVoice: z.string().min(1).optional(),
    geminiVoice: z.string().min(1).optional(),
    /** The Deepgram Aura-2 voice (its model id, e.g. `aura-2-thalia-en`), from Deepgram's own list. */
    deepgramVoice: z.string().min(1).optional(),
    /** The DeepInfra voice: a model's named voice, `default`, or a voice cloned on the account. */
    deepinfraVoice: z.string().min(1).optional(),
    /** The DeepInfra speech model, any one DeepInfra lists. Absent until chosen. */
    deepinfraModel: z.string().min(1).optional(),
    cartesiaVoice: z.string().min(1).optional(),
    googleNeural2Voice: z.string().min(1).optional(),
    googleChirp3Voice: z.string().min(1).optional(),
    elevenLabsModel: z.string().min(1).optional(),
    elevenLabsSpeechModel: z.string().min(1).optional(),
    /**
     * What this host read from each speech engine's own API: its voices, or why
     * the read failed. An engine the host cannot reach (no key) is absent.
     */
    ttsVoices: HostTtsVoices.optional(),
    /**
     * What this host read from each voice provider's API for Settings → Voice
     * calls (spec/07 § The voice agent, § Direct calls): models, voices, speech
     * and transcription models, or why the read failed. Present only for providers this host has a key
     * for. Re-read on `host.voice_catalog_refresh` and when a key changes.
     */
    voiceCatalog: VoiceCatalog,
    /**
     * The on-device speech engines this host has installed (spec/07 §
     * Readiness): Whisper and Parakeet read speech, Kokoro speaks. With the
     * account's keys this is everything a surface needs to tell whether a voice
     * feature can run on this host before the user starts it.
     */
    voiceLocal: z.object({
      whisper: z.boolean(),
      parakeet: z.boolean(),
      kokoro: z.boolean(),
    }),
    /**
     * spec/07 § Call cost — what this host's voice calls have cost, this
     * calendar month (UTC) and in all.
     */
    voiceUsage: z
      .object({
        monthUsd: z.number().nonnegative(),
        monthCalls: z.number().int().nonnegative(),
        allUsd: z.number().nonnegative(),
        allCalls: z.number().int().nonnegative(),
        /** Gemini and OpenAI tokens, as the providers reported them. */
        monthTokens: z.number().int().nonnegative(),
        allTokens: z.number().int().nonnegative(),
        /** Tokens of Local calls run on the account's Claude subscriptions (not in the counts above). */
        monthSubscriptionTokens: z.number().int().nonnegative(),
        allSubscriptionTokens: z.number().int().nonnegative(),
        /** ElevenLabs credits, as ElevenLabs charged them (calls and speech). */
        monthCredits: z.number().nonnegative(),
        allCredits: z.number().nonnegative(),
        /** The ElevenLabs plan's credits this period, as last read from ElevenLabs. */
        elevenLabsPlan: z
          .object({ used: z.number().nonnegative(), limit: z.number().nonnegative() })
          .strict()
          .optional(),
      })
      .strict(),
    /**
     * The voice providers this host has found out of credits and not yet
     * back (spec/07 § A provider that is out of credits). Settings shows each
     * beside its provider. Absent or empty: none known.
     */
    voiceLimits: z.array(HostVoiceLimit).optional(),
    /** Which automatic AI jobs this host runs (`SharedSettings.autoJobs`). */
    autoJobs: AutoJobSettings,
    /**
     * This host's question-expiry setting (`host.settings`), reported back so
     * the Settings surface shows what the host actually holds rather than
     * what it last sent.
     */
    questionExpiry: z.boolean(),
    questionExpirySeconds: z
      .number()
      .int()
      .min(QUESTION_EXPIRY_SECONDS_MIN)
      .max(QUESTION_EXPIRY_SECONDS_MAX),
    /** The built-in guidance, so a surface can show it without shipping a copy. */
    harnessToolsPromptDefault: z.string().optional(),
    /** Each Patch tool's built-in description, by tool name, so a surface can show what an edit replaces. */
    toolPromptDefaults: z.record(z.string(), z.string()).optional(),
    /**
     * Per-host list of skill names to enable for every chat on this host
     * (`skills: string[] | 'all'` in the SDK query options). `'all'` enables
     * every discovered skill; an array enables only the named skills. Absent =
     * SDK default (no explicit configuration).
     */
    harnessSkills: z.union([z.array(z.string().min(1)), z.literal('all')]).optional(),
    /**
     * Whether Claude Code's own persistent memory (auto-memory files) is
     * enabled for chats on this host (spec/14 § Agent behavior).
     */
    harnessMemoryEnabled: z.boolean(),
    /** The MCP servers in Claude Code's own config on this host, every scope (Settings → Tools). */
    claudeMcp: z.array(ClaudeMcpEntry),
    /**
     * Whether this host holds system sleep off while on AC power, between
     * turns as well as during them (Settings → Hosts).
     */
    keepAwakeOnAc: z.boolean(),
    /** The tools each MCP server offered when the host last read it, by server name. */
    mcpTools: z.record(z.string(), McpServerTools),
    /**
     * The AWS profiles this host's `~/.aws/config` and `~/.aws/credentials`
     * name, with each one's own `region` where it sets one: names only, never
     * a secret. Present (even empty) means the host runs Claude on Amazon
     * Bedrock accounts (spec/10 § Backend credentials); absent, it does not.
     */
    awsProfiles: z.array(AwsProfileInfo).optional(),
    /** The folder each fixed-id chat (the Manager) runs in on this host by default: its own, under its own HOME. */
    chatFolders: z.record(z.string(), z.string()).optional(),
    /** Sent only by older servers; nothing shows it. */
    strain: z.array(HostStrainItem).optional(),
  })
  .strict();
export type HostInfoEvent = z.infer<typeof HostInfoEvent>;

/**
 * One stored Claude account on one host, as summarised for a surface (spec/10
 * § Backend credentials — multiple accounts). Mirrors a single
 * `HostAccountEvent`'s credential-state fields, scoped to just this one
 * stored account rather than the "active" one.
 */
export const HostAccountSummary = z
  .object({
    id: z.string().min(1),
    /** User-facing name (Settings list, per-chat account picker). */
    label: z.string().min(1),
    connected: z.boolean(),
    kind: z.enum(['chatgpt', 'apiKey']).optional(),
    error: z.string().optional(),
    /**
     * The login was refused as expired; the host has stopped using it and will
     * not retry until it is signed in again (or a long back-off passes).
     */
    needsSignIn: z.boolean().optional(),
    /**
     * What the provider last refused this account with — a fact for the server
     * to derive the account's state from (spec/10 § Account states). The host
     * does not decide the state; it reports the refusal.
     */
    refusal: AccountRefusal.optional(),
    accountEmail: z.string().min(1).nullable().optional(),
    /**
     * Which Anthropic organisation this account's token authenticates as.
     *
     * The identity patch could not previously establish, which is why it let
     * one account be stored twice under two labels and then reported "every
     * account is out of credit" having asked the same account twice. Two rows
     * with the same value here share one pool of credit and one set of
     * limits. Absent on a credential stored before this was captured.
     */
    organizationId: z.string().min(1).optional(),
    usage: AccountUsage.optional(),
  })
  .strict();
export type HostAccountSummary = z.infer<typeof HostAccountSummary>;

/**
 * The credential state of ONE backend on ONE host (spec/10 § Backend
 * credentials). Replaces the account-wide single-backend report: a host can
 * be connected on one backend and logged out on another, and the surface must
 * be able to say which. Cached per host and replayed in the auth greeting.
 */
export const HostAccountEvent = z
  .object({
    login: z
      .object({
        requestId: z.string(),
        status: z.enum(['pending', 'complete', 'failed', 'cancelled']),
        url: z.string().url().optional(),
        code: z.string().optional(),
        error: z.string().optional(),
      })
      .optional(),
    type: z.literal('host.account'),
    ...hostIdField,
    backendId: z.string().min(1),
    connected: z.boolean(),
    accountEmail: z.string().min(1).nullable().optional(),
    /**
     * The account's Claude usage limits, last reported by this host's SDK
     * (spec/10 § Surface in Settings — Usage). Absent before the SDK has
     * emitted a `rate_limit_event` for either window — the surface shows that
     * as "not reported yet", not an error.
     */
    usage: AccountUsage.optional(),
    /**
     * Every stored account on this (host, backend), for the multi-account
     * Settings list and the per-chat account picker (spec/10 § Backend
     * credentials — multiple accounts). The top-level `connected`/
     * `accountEmail`/`usage` above always mirror the ACTIVE entry in this
     * list.
     */
    accounts: z.array(HostAccountSummary).optional(),
    /** Which entry in `accounts` is the default a chat takes when it names none. */
    activeAccountId: z.string().min(1).optional(),
    /**
     * Why the credential the surface just submitted was NOT stored (spec/10 §
     * Validating a pasted token). One-shot: it describes the request that
     * caused THIS report, so the server does not cache it and a surface that
     * connects later never sees it.
     *
     * `kind: 'rejected'` means Anthropic answered and refused the token — it is
     * bad. `kind: 'unreachable'` means we could not get an answer, so the
     * token's validity is unknown. `kind: 'duplicate'` means the token is
     * good but is for an account already stored: patch refuses it because two
     * credentials for one organisation share one pool of credit, so the
     * second is not somewhere to fail over to — it is the same account under
     * a second name. In every case nothing was written, because saving on an
     * inconclusive check is how a bad token comes to be discovered by a chat
     * that fails an hour later.
     *
     * `accountId` names the stored account a re-connect targeted, and is absent
     * when the request was adding a new account (there is no id yet).
     */
    credentialError: z
      .object({
        accountId: z.string().min(1).optional(),
        kind: z.enum(['rejected', 'unreachable', 'duplicate']),
        message: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict();
export type HostAccountEvent = z.infer<typeof HostAccountEvent>;

/**
 * Voice-device session presence (host → server → surfaces).
 *
 * Emitted when a physical voice device (HA Voice PE, see `16-voice-device.md`)
 * opens or closes an audio session on the host. Surfaces use it to drive the
 * "mid-session" pill on the Speakers row in the Channels box
 * (`14-design-web.md` ## Sidebar → "When a device is mid-session, the row
 * carries a small green pill (e.g. `🎙 kitchen`)").
 *
 * Account-scoped (no `chatId`) so the server's ws-hub fans it out to every
 * connected surface unconditionally. `name` is the user-given device name
 * ("kitchen", "bedroom") resolved from the host's device registry; surfaces
 * render it in the pill. `active: true` on session start, `false` on end.
 */
export const DeviceSessionEvent = z
  .object({
    type: z.literal('device.session'),
    deviceId: z.string().min(1),
    name: z.string().min(1),
    active: z.boolean(),
  })
  .strict();
export type DeviceSessionEvent = z.infer<typeof DeviceSessionEvent>;

/**
 * Host-owned folder registry snapshot (host → server → surfaces).
 *
 * spec/04-chats-and-folders.md § Folders: folders are DEFINED ON THE HOST —
 * it owns the project filesystem and is the only party that knows which folders
 * actually exist. The host publishes its folder list to the server, which
 * relays it to every connected surface so one consistent picker on every
 * surface (new-chat + schedule-editor) is populated from the same list and a
 * folder that exists on the host is one tap away everywhere. The user never
 * has to type or guess an absolute path in the common case.
 *
 * `folders.list` is the full snapshot the host sends on (re)connect;
 * `folders.updated` is the push it sends whenever the set changes (e.g. a chat
 * is spawned into a new folder, or a project root is registered, including
 * after a `host.folder_add` / `host.folder_remove`). Both carry the COMPLETE
 * registry for ONE host — a surface replaces that host's picker group on
 * either event and leaves every other host's alone.
 *
 * Roots and recents are separate lists, not one concatenation, because the
 * picker renders them as distinct sections (spec/04 § Folders: "that host's
 * registered folders first, then folders seen in recent chats") and because
 * only recents are junk-filtered — an explicitly registered root under, say,
 * `/tmp/work` is a deliberate designation and must survive.
 *
 * Account-scoped (no `chatId`) so the server's ws-hub fans them out to every
 * connected surface unconditionally; `hostId` says whose filesystem they
 * describe, so two hosts sharing a path string stay two entries.
 *
 * The published list is NOT a substitute for the host's spawn-time
 * `folder exists` check on the CHOSEN host — a stale/ad-hoc path still fails
 * loudly with `folder_not_found` on send (NO FALLBACK).
 */
const folderRegistryFields = {
  ...hostIdField,
  /** User-designated project roots on this host, in registration order. */
  roots: z.array(z.string().min(1)),
  /** Folders seen in recent chats on this host, most-recent-used first. */
  recent: z.array(z.string().min(1)),
};

export const FoldersListEvent = z
  .object({
    type: z.literal('folders.list'),
    ...folderRegistryFields,
    /**
     * Every chat this host holds, loaded or not (spec/02 § Chat loading). Sent
     * on connect only.
     */
    chatIds: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type FoldersListEvent = z.infer<typeof FoldersListEvent>;

export const FoldersUpdatedEvent = z
  .object({
    type: z.literal('folders.updated'),
    ...folderRegistryFields,
  })
  .strict();
export type FoldersUpdatedEvent = z.infer<typeof FoldersUpdatedEvent>;

// ---------------------------------------------------------------------------
// Surface events (surface → server → host)

/**
 * Per spec/06 ## Special threads — when a user-turn arrives via a non-WS
 * ingress (voice device), the host needs to know so it can:
 * 1. Inject broadcast-sidecar context as a `<system-reminder>` block
 * 2. Auto-route the agent's reply back to the originating channel
 *
 * `kind: 'voice-device'` carries the device id so TTS plays back on the
 * same speaker.
 *
 * SECURITY (group 12 HIGH-1): Surfaces NEVER set this field. The server
 * STRIPS `source` from any `chat.input` arriving on the surface ingress path
 * (see ws-hub `handleSurfaceEvent` case 'chat.input'). Only the voice-device
 * transcript hook is allowed to attach a `source`. A surface that includes it
 * would otherwise be able to spoof the reply-router into delivering the next
 * assistant turn to an attacker-chosen voice device.
 */
export const VoiceAppSurfaceKind = z.enum(['web', 'desktop', 'mobile']);
export type VoiceAppSurfaceKind = z.infer<typeof VoiceAppSurfaceKind>;

/**
 * Another chat's message (`patch_send_to`, a call's send to chat). Set only by the server's relay,
 * which checks that the host asking owns the sending chat and takes the title from its own record.
 */
const ChatSource = ChatSender.extend({ kind: z.literal('chat') }).strict();

/** The MCP app a message came from: its server and the tool whose result it draws. */
export const McpAppRef = z
  .object({ server: z.string().min(1).max(200), tool: z.string().min(1).max(200) })
  .strict();
export type McpAppRef = z.infer<typeof McpAppRef>;

/**
 * Who spoke, on a shared voice device (spec/16 § Who is speaking), as the host judged it. Absent on
 * a person's own phone or computer, where whoever speaks is signed in as them.
 */
export const SpeakerStamp = z
  .object({
    role: VoiceProfileAccess,
    /** The person recognised; absent when nobody was. */
    name: z.string().optional(),
    /** `voiceprint`: recognised. `trusted-device`: the owner trusts everyone at this device. `none`: neither. */
    by: z.enum(['voiceprint', 'trusted-device', 'none']),
  })
  .strict();
export type SpeakerStamp = z.infer<typeof SpeakerStamp>;

export const ChatInputSource = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('voice-device'),
      deviceId: z.string().min(1),
      speaker: SpeakerStamp.optional(),
    })
    .strict(),
  /**
   * Group 13: voice on phone/web/desktop app surfaces. The host stamps
   * this onto a `chat.input` event after Whisper transcribes mic audio
   * received over the audio WSS at `/audio/<sessionId>`.
   *
   * Surfaces NEVER set `source.kind === 'voice-app'` directly — only the
   * host (streamed-note / call transcripts) and the server's
   * `POST /api/voice/note` route (uploaded single-clip transcripts) attach
   * it, since the only legitimate source is a transcript produced from an
   * authenticated Whisper run.
   *
   * `sessionId` is present for streamed audio-WSS turns (it binds the reply's
   * TTS back to the originating session). It is OMITTED for an uploaded
   * voice-note clip (`POST /api/voice/note`, spec/07 § End-to-end voice
   * transport): there is no live audio session — the clip is transcribed once
   * and the reply routes as text — so the field is optional.
   */
  z
    .object({
      kind: z.literal('voice-app'),
      surfaceKind: VoiceAppSurfaceKind,
      sessionId: z.string().min(1).optional(),
      /** Set when the app is a shared screen (spec/16 § Screens). */
      speaker: SpeakerStamp.optional(),
    })
    .strict(),
  /**
   * A job's fire delivering into an existing chat (spec/08 ## Action — a
   * `message` action, or a later fire of a `continue` one). Set only by the
   * server's job dispatcher. It is how the host tells a job tick from the
   * user's own message: only the latter takes a chat out of Hidden (spec/04 §
   * Hidden).
   */
  z
    .object({
      kind: z.literal('job'),
      jobId: z.string().min(1),
      /** The job's name, or the line a chat's subscription gave: what the row says started the turn. */
      name: z.string().optional(),
      /** The job's autonomy prompt. The host puts it in front of the message the agent reads; the record's message does not carry it. */
      autonomy: z.string().optional(),
      /** The webhook request that fired it, whole. The host shows it to the agent after the message. */
      event: z.record(z.string(), z.unknown()).optional(),
      /**
       * On a webhook's fire: the mark its request's text is wrapped in, in the message and in
       * `event` (`markWebhookText`). The host says what it means and records the message without it.
       */
      mark: z.string().min(1).optional(),
      /** A person gave this job or subscription full access. Absent on a marked fire: the run is restricted. */
      access: z.literal('full').optional(),
      /** A restricted turn created or edited the job: its runs are restricted whatever was granted (protocol 21). */
      restricted: z.literal(true).optional(),
    })
    .strict(),
  /**
   * A Pad's Send (or the agent's collect) delivering the user's batch of
   * changes into the Pad's chat. Set only by the server's Pad routes. The
   * message is written by Patch from what the user did in the Pad, not typed,
   * so a surface renders it as system input rather than a user bubble.
   */
  z
    .object({
      kind: z.literal('pad'),
      padId: z.string().min(1),
      /** The Pad's name: what the row and the agent's label say it came from. */
      name: z.string().optional(),
    })
    .strict(),
  /**
   * A view's Send delivering the user's marks into the view's chat (spec/14 §
   * Views). Set only by the server's view routes; written by Patch, not typed.
   */
  z
    .object({
      kind: z.literal('view'),
      viewId: z.string().min(1),
      /** The view's title. */
      name: z.string().optional(),
    })
    .strict(),
  /**
   * A message an MCP app's frame asked to send (`ui/message`). The text is the app's, whether or
   * not the person pressed anything in it. Set only by the server, from the `fromApp` the surface
   * declared; the names are the surface's word for which app it was drawing.
   */
  McpAppRef.extend({ kind: z.literal('mcp-app') }).strict(),
  ChatSource,
]);
export type ChatInputSource = z.infer<typeof ChatInputSource>;
/** A job's fire into a chat, as the server's dispatcher stamped it. */
export type JobSource = Extract<ChatInputSource, { kind: 'job' }>;
/** Something the agent put in front of the person that wrote back into the chat: its text was made there, not typed. */
export type PanelSource = Extract<ChatInputSource, { kind: 'pad' | 'view' | 'mcp-app' }>;

export const ChatInputEvent = z
  .object({
    type: z.literal('chat.input'),
    chatId: z.string().min(1),
    message: z.string(),
    /**
     * Idempotency key. Server dedupes on `(accountId, chatId, localId)` —
     * NOTE this is a **separate dedupe space** from `chat.spawn_request.localId`
     * (which is keyed on `(accountId, 'spawn', localId)` since there is no
     * chatId at spawn time). A surface can reuse the same localId string
     * across spawn vs input without collision.
     */
    localId: z.string().min(1),
    /**
     * Optional ingress metadata for special threads (group 11). Surfaces
     * never set this — only the server's voice-device
     * ingress hooks do. The host uses it for reply routing + broadcast
     * sidecar context.
     */
    source: ChatInputSource.optional(),
    /** A restricted chat or turn sent or scheduled this: the turn it starts is restricted (protocol 21). */
    restricted: z.literal(true).optional(),
    /**
     * A surface's statement that this text came from an MCP app it was drawing, not from the
     * person. The server replaces it with a `source` of kind `mcp-app`; a host never sees it.
     */
    fromApp: McpAppRef.optional(),
    /**
     * A surface's statement that this text was heard by an open microphone and sent with no
     * press: a screen's one-way call. From a screen the server accepts it only when the screen
     * trusts everyone, and records who spoke in `source`; a host never sees this field.
     */
    spoken: z.literal(true).optional(),
    /**
     * Composer attachments (spec/14 & spec/15 § Composer — "Attachments
     * (images + files)"). Refs only (bytes were uploaded to
     * `POST /api/chats/:chatId/attachment` first). The host resolves each id
     * to the on-disk copy it stored and feeds the files into the Claude turn by
     * path. Additive/optional so a plain text turn is unchanged.
     */
    attachments: z.array(AttachmentRef).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
    /**
     * Per-chat tool gating (patch/todo.md — "Show the tools in the chat … allow
     * the user to turn them on and off"). The names of tools the user has
     * switched OFF for this chat in the surface's Tools panel. The host merges
     * them into the SDK `disallowedTools` for the turn so a disabled tool is
     * removed from the model's context entirely — the agent can't reach for it.
     * The host keeps the set on the chat, so it holds for every later turn
     * whoever starts it, and a mid-chat toggle takes effect on the next message.
     * Read only from a person's message. Omitted ⇒ unchanged; empty ⇒ every
     * tool back on. (A host below protocol 24 reads omitted as empty.)
     */
    disabledTools: z.array(z.string().min(1)).optional(),
    /**
     * Address this input at a specific branch (spec/04 § Branching — "chat.input
     * … address a branch, not only the chat"). Absent means the chat's active
     * branch — today's behaviour, unchanged. Naming a non-active branch runs
     * (or queues behind) a turn on THAT track, independent of whatever the
     * active branch is doing.
     */
    branchId: z.string().min(1).optional(),
    /**
     * A person re-running a turn that already has a bubble (spec/12 § Retry in
     * place): the seq of that turn's ORIGINAL user message. The host sends the
     * message again as a new turn and stamps the resulting `chat.message` with
     * the same `retryOfSeq`, so every surface folds it into the existing bubble
     * as another attempt (the `< >` pager) instead of drawing it a second time.
     * Additive/optional: absent means a brand new turn.
     */
    retryOfSeq: z.number().int().nonnegative().optional(),
    /**
     * "Send, wait until agent finished" (spec/04 § Message queueing): behind a
     * running turn, hold this message until that turn ends instead of handing
     * it over at the next tool boundary. Absent means a plain send. No effect
     * on an idle chat.
     */
    afterTurn: z.boolean().optional(),
    /**
     * The host-started/agent-driven origin of this turn (spec/09 § Whose turn it
     * was). Set by the server's agent-facing `send-to` route (the CLI) so
     * `patch_activity` reports the turn as `kind: 'machine'`; surfaces never set it.
     */
    origin: z.literal('machine').optional(),
    /**
     * The host started this turn itself, not a person (a goal resubmit, a
     * blocking hook), and says why. Set only on a turn the host sends to the
     * server queue; the host reads it back when the queue hands the turn over.
     */
    trigger: z
      .discriminatedUnion('kind', [
        z
          .object({
            kind: z.literal('goal'),
            goalKind: GoalTriggerKind.optional(),
            reason: z.string(),
          })
          .strict(),
        z
          .object({
            kind: z.literal('hook'),
            hooks: z.array(z.object({ hookId: z.string(), hookName: z.string() }).strict()),
          })
          .strict(),
      ])
      .optional(),
    /** Text the host puts in front of the message (a voice hand-off it queued with the server itself). */
    voicePrefix: z.string().optional(),
    /** An agent's send that brings a hidden or snoozed chat back (`revealTarget`). */
    reveal: z.boolean().optional(),
    /** A `patch_send_to` goal for a message held while the host was away: armed before the message is delivered. */
    goal: z.string().min(1).optional(),
    /** The message is already in the chat at this seq (a voice hand-off): delivered without a second entry or a waiting chip. */
    drawnAtSeq: z.number().int().nonnegative().optional(),
    /** An edit forks the session at this point (spec/04 § Branching); the turn runs on the new branch. */
    fork: z
      .object({
        throughNativeId: z.string().nullable(),
        fromSessionId: z.string().optional(),
      })
      .strict()
      .optional(),
    /**
     * The message answers this decision card (spec/09 § `patch_decide`; protocol 29): its text is the note, or
     * on a `text` card the answer. Only a person's message may carry it: the server refuses it from an app or
     * an overheard screen, and the host from anything that is not a person's turn.
     */
    answers: DecisionAnswer.optional(),
  })
  .strict();
export type ChatInputEvent = z.infer<typeof ChatInputEvent>;

/**
 * A turn that needs a run of its own: it cannot be handed to the agent in the
 * middle of another turn (spec/04 § Message delivery).
 */
export function ownsTurn(event: ChatInputEvent): boolean {
  return (
    event.fork !== undefined ||
    event.trigger !== undefined ||
    event.source?.kind === 'job' ||
    event.source?.kind === 'pad' ||
    event.restricted === true ||
    event.afterTurn === true
  );
}

/**
 * Host -> server: a turn the host cannot start now, or started itself, for the
 * server's queue to hold. It is the same message as a `chat.input`; the host
 * sends it back for the queue to hand over once the chat is free. A message
 * the server had already handed over goes back to its place in the queue.
 */
export const HostQueueInputEvent = z
  .object({
    type: z.literal('host.queue_input'),
    hostId: z.string().min(1),
    event: ChatInputEvent,
  })
  .strict();
export type HostQueueInputEvent = z.infer<typeof HostQueueInputEvent>;

/**
 * Permission decision. `approve` and `deny` are the simple cases; the
 * surface emits the response inline. `approve_with_edits` is the channel for
 * a decision whose CONTENT has to reach the tool (spec/03 § Answering with
 * content): the host substitutes the surface-supplied `editedNewString`
 * into the pending tool's arguments before forwarding the call. Where it
 * lands is per-tool — `Edit.new_string` / `Write.content` /
 * `NotebookEdit.new_source` for the Monaco-edited file content, and
 * `AskUserQuestion.answers` for the options the user picked.
 *
 * `approve_with_session_allow` is option 2 of the backend's own three
 * (spec/15-design-mobile.md § Chat detail — "Yes, allow all <X> during this
 * session"): this call is approved AND the tool is added to the running
 * SDK session's own permission rules (`PermissionUpdate` with
 * `destination: 'session'`, built in `buildCanUseTool` — sdkBackend.ts), so
 * the SDK itself stops escalating that tool to `canUseTool` for the rest of
 * the session, rather than Patch tracking an always-allow set of its own.
 */
export const PermissionDecision = z.enum([
  'approve',
  'deny',
  'approve_with_edits',
  'approve_with_session_allow',
]);
export type PermissionDecision = z.infer<typeof PermissionDecision>;

export const ChatPermissionResponseEvent = z
  .object({
    type: z.literal('chat.permission_response'),
    requestId: z.string().min(1),
    /**
     * Chat the request belongs to. Optional on the surface→host ingress
     * (the host keys pending requests by `requestId` alone, per the
     * spec/03 wire table `{requestId, approve}`). REQUIRED on the
     * host→surface echo the host emits when it resolves a request via
     * the spoken yes/no voice path (spec/07 ## Permission prompts during
     * voice: "host parses 'yes' / 'no' and emits chat.permission_response").
     * Surfaces need the chatId to flip the matching inline permission card —
     * they did not initiate the spoken resolution so they cannot supply it.
     */
    chatId: z.string().min(1).optional(),
    /**
     * Backwards-compat boolean flag. `true` ↔ `decision === 'approve'`
     * (or `'approve_with_edits'` / `'approve_with_session_allow'`);
     * `false` ↔ `'deny'`. Surfaces SHOULD emit `decision` for new code
     * paths; `approve` is preserved so older surfaces (CLI, mobile)
     * continue to work without changes.
     */
    approve: z.boolean(),
    /** Group 19: explicit decision discriminator. */
    decision: PermissionDecision.optional(),
    /**
     * Required iff `decision === 'approve_with_edits'` — required meaning
     * PRESENT and a string, not non-empty. The empty string is a meaningful
     * value: it means "replace the content with nothing", i.e. an `Edit` whose
     * `new_string` is `''` or a `Write` of an empty file. ONE string, whose
     * meaning is fixed by the pending tool (spec/03 § Answering with
     * content): for a file edit it is the full new file content (the
     * `new_string` / `content` / `new_source` the agent proposed, as the
     * user tweaked it in Monaco); for `AskUserQuestion` it is the JSON
     * encoding of `{[questionText]: selectedOptionLabel}`, a multi-select's
     * labels joined with `, `. It is NOT a second, question-shaped field
     * because when this was designed every schema was `.strict()` on every
     * reader, so an unknown key made `decode` drop the whole frame, and host
     * hosts OTA behind the web surface often enough that a new field would
     * hang the chat on any host that hadn't caught up. That constraint is gone
     * (spec/03 § Forward compatibility — a host now ignores a field it does
     * not know); this channel stays as it is because it works end to end. Host substitutes this into the SDK tool call before granting
     * permission. NO FALLBACK: callers/consumers must pair this with the
     * matching decision; `assertValidPermissionResponse` (codec) enforces it.
     * Renamed from the original `editedDiff` in group 20 — the field never
     * carried diff text, only new content.
     */
    editedNewString: z.string().nullable().optional(),
    /**
     * Surface→host, `decision === 'deny'` only: the user's own words on why
     * they refused. The host hands it to the agent as the tool's deny message
     * so it can act on it. Absent → the generic denial.
     */
    reason: z.string().optional(),
    /**
     * Surface→server: the words of the notification this was answered from. An approval given there counts
     * only when they are the server's own and say all of the request (spec/09 § Notification actions).
     */
    notice: z.string().optional(),
    /**
     * Host→surface echo ONLY (spec/14 § Main chat panel — Question
     * prompts): the `{[questionText]: selectedOptionLabel}` this
     * `AskUserQuestion` was actually resolved with, decoded from
     * `editedNewString` once here rather than left for every surface to
     * re-parse. Present only when the host resolved an `AskUserQuestion`
     * with `approve_with_edits` — never sent by a surface, and absent for
     * every other permission kind. Without it, a surface that did not
     * originate the resolution (a second connected tab, the voice echo, a
     * reconnect after the host settled it) has no way to know what was
     * picked, and its question card can only say "Answered" with every
     * option blank.
     */
    answers: z.record(z.string(), z.string()).optional(),
    /**
     * Host→surface echo ONLY: `expiry` when nobody answered and the request's
     * window ran out. Lets the server tell a turn that went on without the
     * user from one they steered, so it does not ring "finished" for it.
     */
    by: z.literal('expiry').optional(),
    /**
     * Host→surface echo ONLY: the request went away unanswered, with the turn or the process that asked.
     * Beside `by` and not a value of it, which an older reader would refuse the whole frame over.
     */
    withdrawn: z.literal(true).optional(),
    /** Surface → server ONLY: the device's check, which the server takes off before the host is told (spec/10 § Device check). */
    check: CheckProof.optional(),
    /** With `decision: 'approve'`: allow more than this once, at a level the request offered (`request.levels`). The host's echo carries the level it was settled at. */
    level: Level.optional(),
    /** Host→surface echo ONLY: when it was settled, ms epoch. */
    at: z.number().int().positive().optional(),
    /** Host→surface echo ONLY, with `withdrawn`: the turn was stopped, or the process that asked ended. */
    cause: z.enum(['stopped', 'ended']).optional(),
  })
  .strict();
export type ChatPermissionResponseEvent = z.infer<typeof ChatPermissionResponseEvent>;

/**
 * Cross-field invariant for `chat.permission_response`: when
 * `decision === 'approve_with_edits'`, `editedNewString` MUST be a string. The
 * empty string passes — it is a meaningful answer meaning "replace the content
 * with nothing" (an `Edit` deleting its `new_string`, a `Write` of an empty
 * file). `undefined`/`null` still throw: an absent field is an answer that was
 * lost, not an answer of nothing. Kept outside the zod object so the strict
 * discriminated-union remains a plain ZodObject.
 */
export function assertValidPermissionResponse(ev: ChatPermissionResponseEvent): void {
  if (ev.decision === 'approve_with_edits') {
    if (typeof ev.editedNewString !== 'string') {
      throw new Error(
        "chat.permission_response: decision='approve_with_edits' requires editedNewString",
      );
    }
  }
}

export const ChatSpawnRequestEvent = z
  .object({
    type: z.literal('chat.spawn_request'),
    /**
     * The host to run on. REQUIRED (spec/04 § Spawn). A spawn that names no
     * host is rejected here rather than routed to whichever host happens to
     * be attached — the same folder string on two hosts is two different
     * directories, so guessing means running in the wrong one.
     */
    ...hostIdField,
    folder: z.string().min(1),
    prompt: z.string().optional(),
    /** Who started it, when it was not a person: the server's job dispatcher, or another chat's agent. */
    source: ChatInputSource.optional(),
    parentChatId: z.string().min(1).optional(),
    name: z.string().optional(),
    /**
     * Server-allocated ULID. When present, the host uses this id rather
     * than generating its own (canonical: server allocates — see spec/04).
     * Optional for back-compat with unit tests; production paths always set it.
     */
    chatId: z.string().min(1).optional(),
    /** Server → host: where the server's record of this chat ends, so the host numbers on from there. */
    nextSeq: z.number().int().nonnegative().optional(),
    /**
     * Idempotency key for the spawn request itself — host dedupes on
     * `(accountId, 'spawn', localId)` so a surface retrying the same
     * spawn doesn't end up with two chats. **Separate dedupe space** from
     * `chat.input.localId`: a surface can reuse the same string across
     * spawn vs input without collision.
     */
    localId: z.string().min(1).optional(),
    /**
     * Spawn the chat into HIDDEN rather than the active inbox (spec/04 §
     * Hidden, spec/08 ## Action): a job whose runs are background noise sets
     * this through its action's `startHidden`. User-initiated spawns leave it
     * unset → active.
     */
    hidden: z.boolean().optional(),
    /**
     * OPTIONAL at every spawn site. From the NAMED host's catalogue, fixed for
     * the chat's life, and it selects the backend the chat runs on. Omitted,
     * the chat takes that host's last-used model (spec/04 § Spawn) — resolving
     * it belongs to the host, not to the protocol, so the contract must not
     * oblige any caller to supply one. A host that has never read a catalogue
     * has no last-used model, and a spawn there naming none is an error saying
     * so — resolved on the host, not defaulted here.
     */
    /**
     * Surface → server only (spec/04 § Tasks): file the new chat under this
     * task. The server records it and STRIPS the field before relaying, so a
     * host never sees it.
     */
    taskId: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    /**
     * SDK `query()` permission mode (CLI `--dangerously-skip-permissions` →
     * `'bypassPermissions'`). Maps to the Agent SDK `options.permissionMode`
     * (spec/13 ## Flag pass-through). Unset, the chat resolves through the
     * host's default (spec/02 § Permission mode).
     */
    permissionMode: PermissionMode.optional(),
    /**
     * The shared account this chat is LOCKED to (spec/10 § Backend
     * credentials — preferred account): a turn waits on it when it has no
     * credit rather than moving on, and a failure is attributed to the key the
     * turn actually ran on. Fixed for the chat's life. An id the host does
     * not hold is refused.
     *
     * Not `accountId`: that key is a retired pin still sitting in old chat
     * meta, and reading it back as a preference would revive every one of them.
     */
    preferredAccountId: z.string().min(1).optional(),
    /**
     * Tools the chat starts with switched off (spec/02 § Tools switched off): the list of the job
     * that starts it, or of the chat it continues. Set by the server (protocol 25).
     */
    disabledTools: z.array(z.string().min(1)).optional(),
    /**
     * Set the chat's goals (spec/04 § Goals) the moment it is created — a job's
     * `spawn`/`continue` action's own `goals` field (spec/08 ## Action).
     * Optional; a user-initiated spawn never sets it.
     */
    goals: GoalSetInput.optional(),
    /**
     * Arm a recurring loop on the chat the moment it is created — a job's
     * `spawn`/`continue` action's own `loop` field (spec/08 ## Action). Same
     * `every`/`message` as `chat.loop_request`. Optional; a user-initiated
     * spawn never sets it.
     */
    loop: z
      .object({ every: z.string().min(1), message: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type ChatSpawnRequestEvent = z.infer<typeof ChatSpawnRequestEvent>;

/**
 * A chat's per-chat permission-mode override (spec/03 § Surface events,
 * spec/02 § Permission mode). Takes precedence over its host's default and
 * takes effect on the next turn.
 *
 * OMITTING `permissionMode` CLEARS the override — it does not mean "no
 * change". A frame with nothing to say is not sent at all, so the only reason
 * to send this without the field is to fall back to the host default, and
 * making that the meaning is what gives the surface a way to undo an override.
 */
export const ChatSettingsEvent = z
  .object({
    type: z.literal('chat.settings'),
    chatId: z.string().min(1),
    permissionMode: PermissionMode.optional(),
  })
  .strict();
export type ChatSettingsEvent = z.infer<typeof ChatSettingsEvent>;

/**
 * The one message Continue sends (spec/12 § Continue): visible in the chat,
 * the same on every surface and every path that carries a cut-off turn on.
 */
export const CONTINUE_TEXT = 'Continue';

/**
 * Surface → server → host: Continue on a failed turn (spec/12 §
 * Continue). The host carries the turn on through a visible message in the
 * chat; nothing is added to it unseen.
 */
export const ChatContinueRequestEvent = z
  .object({
    type: z.literal('chat.continue_request'),
    chatId: z.string().min(1),
    /** The turn whose failure the person saw (`chatStatus.lastEnd.turnId`); a newer failure makes this one stale. Never passed to the host. */
    turnId: z.string().min(1).optional(),
  })
  .strict();
export type ChatContinueRequestEvent = z.infer<typeof ChatContinueRequestEvent>;

/**
 * Server → host: a message the server held for this chat while its host was
 * offline waited the full holding time and was not delivered (spec/12 §
 * Host-offline UX). Held for the host like the message was, so the chat's own
 * writer records it in the chat as a `chat.error` (`held_message_expired`) when
 * it returns. The server has already told surfaces and set the chat's status either way.
 */
export const ChatHeldInputExpiredEvent = z
  .object({
    type: z.literal('chat.held_input_expired'),
    chatId: z.string().min(1),
    /** The message that was not delivered, as the user wrote it. */
    text: z.string(),
    /** ms-epoch the server began holding it. */
    heldAt: z.number().int().nonnegative(),
    /** The host's name as the server knows it, so the chat names the machine. */
    hostName: z.string().min(1),
  })
  .strict();
export type ChatHeldInputExpiredEvent = z.infer<typeof ChatHeldInputExpiredEvent>;

/** How long the server holds a message for an offline host before it expires. */
export const HELD_INPUT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** What a chat says about a message its offline host never received. */
export function heldMessageExpiredText(hostName: string, text: string): string {
  const days = Math.round(HELD_INPUT_MAX_AGE_MS / 86_400_000);
  const quoted = text.length > 80 ? `${text.slice(0, 80)}…` : text;
  return `Not delivered: this message waited ${days} days for ${hostName} to come back online. Send it again when ${hostName} is online. “${quoted}”`;
}

/**
 * Server → host: the host was away and is back (spec/12 § Chat status). The
 * chat's own writer records `text` as one quiet system line, so it stays in the
 * record in the host's own order.
 */
export const ChatHostOfflineSpanEvent = z
  .object({
    type: z.literal('chat.host_offline_span'),
    chatId: z.string().min(1),
    /** The host's name as the server knows it. */
    hostName: z.string().min(1),
    /** ms-epoch the server first read the host as offline, and when it was back. */
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
  })
  .strict();
export type ChatHostOfflineSpanEvent = z.infer<typeof ChatHostOfflineSpanEvent>;

export const ChatStopRequestEvent = z
  .object({
    type: z.literal('chat.stop_request'),
    chatId: z.string().min(1),
    /**
     * Stop a specific branch's turn (spec/04 § Branching). Absent means the
     * chat's active branch — today's behaviour, unchanged.
     */
    branchId: z.string().min(1).optional(),
    /**
     * The turn the person was looking at when they pressed Stop (`chatStatus.turnId`). The server
     * stops only if that turn is still the one running, and answers a change `stale` otherwise;
     * it never passes this on to the host. Absent from an older surface: Stop ends what is running.
     */
    turnId: z.string().min(1).optional(),
  })
  .strict();
export type ChatStopRequestEvent = z.infer<typeof ChatStopRequestEvent>;

/**
 * Retired: a per-command cancel that no surface sends any more. Stop
 * (`chat.stop_request`) is the only way to end a running command. The type stays
 * so a build that still sends it is accepted and ignored rather than refused.
 */
export const ChatToolCancelRequestEvent = z
  .object({
    type: z.literal('chat.tool_cancel_request'),
    chatId: z.string().min(1),
    /** The `callId` of the running `chat.tool_call` to cancel. */
    callId: z.string().min(1),
  })
  .strict();
export type ChatToolCancelRequestEvent = z.infer<typeof ChatToolCancelRequestEvent>;

export const ChatResumeRequestEvent = z
  .object({
    type: z.literal('chat.resume_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatResumeRequestEvent = z.infer<typeof ChatResumeRequestEvent>;

/**
 * Stop waiting out a usage limit and run the parked turn NOW (spec/10 § Usage).
 *
 * The auto-resume is a promise about a future moment, and sometimes the
 * situation has changed before it: a limit reset early, an account was topped
 * up, another was added. Without this the only way to act on that was to retype
 * the message, which loses the queue position and duplicates the turn.
 *
 * A no-op when the chat is not parked. Fires the pending turn on whatever
 * account the host now resolves to — which may be a different one from the
 * account that ran out.
 */
export const ChatResumeNowRequestEvent = z
  .object({
    type: z.literal('chat.resume_now_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatResumeNowRequestEvent = z.infer<typeof ChatResumeNowRequestEvent>;

/**
 * Cancel a still-pending queued turn (spec/04 ## Message queueing). The surface
 * fires this when the user removes a queued message before it runs. The host
 * drops the matching `localId` from the chat's queue and echoes
 * `chat.dequeued{ reason: 'cancelled' }`. A no-op if the turn already started
 * (it can be stopped with `chat.stop_request` instead) or never existed.
 */
export const ChatUnqueueRequestEvent = z
  .object({
    type: z.literal('chat.unqueue_request'),
    chatId: z.string().min(1),
    localId: z.string().min(1),
    /** Set by the server when it passes the request on to a host that holds the message. */
    ...forSurfaceIdField,
  })
  .strict();
export type ChatUnqueueRequestEvent = z.infer<typeof ChatUnqueueRequestEvent>;

/**
 * Promote a still-pending queued turn to the HEAD of the chat's queue and
 * interrupt the in-flight turn so it runs next (spec/04 ## Message queueing —
 * "I meant this instead, stop what you're doing"). The host moves the
 * matching `localId` to the front (other queued turns keep their relative
 * order) and then stops the running turn exactly as `chat.stop_request` does,
 * emitting `chat.stopped{ reason: 'user-stop' }`. A no-op — with NO interrupt —
 * if the `localId` is not a still-pending queued turn.
 */
export const ChatPromoteRequestEvent = z
  .object({
    type: z.literal('chat.promote_request'),
    chatId: z.string().min(1),
    localId: z.string().min(1),
    /** Set by the server when it passes the request on to a host that holds the message. */
    ...forSurfaceIdField,
  })
  .strict();
export type ChatPromoteRequestEvent = z.infer<typeof ChatPromoteRequestEvent>;

/**
 * Replace the typed text of a still-pending queued turn (spec/04 ## Message
 * queueing § Edit). The turn keeps its queue place, its attachments and
 * whatever the host folded around the typed text when it accepted it. The
 * host echoes `chat.queued` with the same `localId`/`queueSeq` and the new
 * text. A no-op if the `localId` is not a still-pending queued turn — an edit
 * never runs as a new turn.
 */
export const ChatEditQueuedRequestEvent = z
  .object({
    type: z.literal('chat.edit_queued_request'),
    chatId: z.string().min(1),
    localId: z.string().min(1),
    message: z.string(),
    /** Set by the server when it passes the request on to a host that holds the message. */
    ...forSurfaceIdField,
  })
  .strict();
export type ChatEditQueuedRequestEvent = z.infer<typeof ChatEditQueuedRequestEvent>;

/**
 * Where a fork resumes the provider's session, found by the server from its own
 * record of the chat (spec/04 § Forking) and sent with the request: the provider
 * id of the last entry the new branch keeps (`null`: it starts from an empty
 * context) and the session that entry was written in. The host never reads its
 * own log to find it. A surface's own value is replaced.
 */
export const ForkPoint = z
  .object({
    throughNativeId: z.string().min(1).nullable(),
    fromSessionId: z.string().min(1).optional(),
  })
  .strict();
export type ForkPoint = z.infer<typeof ForkPoint>;

/**
 * Edit a user turn, forking a new TRACK from it (spec/04 § Branching). `seq` is
 * the seq of the user message being edited and `message` its replacement text.
 * The host forks the active branch's Claude session at the turn immediately
 * before `seq`, makes the new branch active, and runs `message` as its first
 * turn — the original track is left untouched and remains switchable-to.
 *
 * `localId` is the same idempotency key space as `chat.input`.
 */
export const ChatForkRequestEvent = z
  .object({
    type: z.literal('chat.fork_request'),
    chatId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** May be empty when `attachments` carry the turn, as on `chat.input`; the host refuses empty with no attachments. */
    message: z.string(),
    localId: z.string().min(1),
    /** Attachments for the replacement turn (same refs and limits as `chat.input`). */
    attachments: z.array(AttachmentRef).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
    /** The Tools panel's OFF set, as on `chat.input`. */
    disabledTools: z.array(z.string().min(1)).optional(),
    /** Set by the server on its way to the host; the host refuses a request without it. */
    forkPoint: ForkPoint.optional(),
  })
  .strict();
export type ChatForkRequestEvent = z.infer<typeof ChatForkRequestEvent>;

/**
 * Start a SIDE thread off the message at `seq` (spec/04 § Side threads). Unlike
 * a fork, the shared prefix runs up to AND INCLUDING that message — which may be
 * a user OR an assistant turn — and `message` is a NEW question rather than a
 * replacement. The host creates a `side N` branch and runs `message` there on
 * its own independent pump (spec/04 § Parallel branches) — it does NOT become
 * active, so the main track's continuation runs alongside it, untouched.
 *
 * `localId` is the same idempotency key space as `chat.input`.
 */
export const ChatSideRequestEvent = z
  .object({
    type: z.literal('chat.side_request'),
    chatId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    message: z.string().min(1),
    localId: z.string().min(1),
    /**
     * Which branch `seq` belongs to (spec/14 § Side threads panel — "Side
     * threads can branch again from inside the panel"). Absent means the
     * chat's active branch — the ordinary main-track trigger, unchanged.
     * Naming a side branch forks a NEW side thread off a message inside that
     * branch's own track, parented to it rather than to the active branch.
     */
    branchId: z.string().min(1).optional(),
    /** Set by the server on its way to the host; the host refuses a request without it. */
    forkPoint: ForkPoint.optional(),
  })
  .strict();
export type ChatSideRequestEvent = z.infer<typeof ChatSideRequestEvent>;

/**
 * Make `branchId` the chat's active track (spec/04 § Branching). The host
 * repoints `activeBranchId` — and therefore `sessionId` — at that branch
 * and emits `chat.branches` + `chat.state`; the surface re-replays to render
 * the newly-active track. Refused (`branch_not_found`) for an unknown branch.
 */
export const ChatBranchSwitchRequestEvent = z
  .object({
    type: z.literal('chat.branch_switch_request'),
    chatId: z.string().min(1),
    branchId: z.string().min(1),
  })
  .strict();
export type ChatBranchSwitchRequestEvent = z.infer<typeof ChatBranchSwitchRequestEvent>;

export const ChatFocusChangeEvent = z
  .object({
    type: z.literal('chat.focus_change'),
    // `null` unsubscribes (the surface is not watching any chat).
    chatId: z.string().min(1).nullable(),
    // Stamped by the server hub on the surface→host hop so the host can
    // re-target the originating surface's open voice session (focus-follow,
    // spec/07 ## Focus-follow). Surfaces never set it; the hub overwrites.
    ...forSurfaceIdField,
  })
  .strict();
export type ChatFocusChangeEvent = z.infer<typeof ChatFocusChangeEvent>;

/**
 * Surface → host: the user is interacting with (typing into, picking from) the
 * open question card on `chatId`. The host gives the pending question a fresh
 * window, so a long free-text answer cannot outlast the countdown while it is
 * being written. A no-op when nothing is pending on the chat.
 */
export const ChatQuestionActivityEvent = z
  .object({
    type: z.literal('chat.question_activity'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatQuestionActivityEvent = z.infer<typeof ChatQuestionActivityEvent>;

/**
 * Surface → server: this chat's composer now holds `text` (spec/14 § Composer
 * — server-owned drafts, spec/15 § Composer). The SERVER holds the draft, not
 * the host: a chat's host can be asleep and the draft still has to reach
 * every other open surface. Sent debounced by the surface (a pause in typing),
 * never per-keystroke. Whitespace-only `text` is accepted here rather than
 * forcing the surface to know to send `composer_draft.clear` instead — the
 * store applies the same not-a-draft rule (`hasDraftText`) and emits
 * `composer_draft.cleared` outward either way.
 */
export const ComposerDraftSetEvent = z
  .object({
    type: z.literal('composer_draft.set'),
    chatId: z.string().min(1),
    text: z.string(),
    /**
     * When the person made this edit (the surface's clock) and what that clock read as the frame left, so the server
     * can place the edit on its own clock whatever the surface's clock says; the newest edit wins, not the last to
     * arrive. Both or neither; a surface that sends neither is taken as editing when the write arrives.
     */
    at: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type ComposerDraftSetEvent = z.infer<typeof ComposerDraftSetEvent>;

/**
 * Surface → server: drop `chatId`'s draft outright — sent on send, on a
 * composer emptied back out, or when the chat is deleted. Equivalent to
 * `composer_draft.set` with empty text, but explicit so a call site clearing
 * a draft doesn't have to reason about the empty-string special case.
 */
export const ComposerDraftClearEvent = z
  .object({
    type: z.literal('composer_draft.clear'),
    chatId: z.string().min(1),
    /**
     * When the person made this edit (the surface's clock) and what that clock read as the frame left, so the server
     * can place the edit on its own clock whatever the surface's clock says; the newest edit wins, not the last to
     * arrive. Both or neither; a surface that sends neither is taken as editing when the write arrives.
     */
    at: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type ComposerDraftClearEvent = z.infer<typeof ComposerDraftClearEvent>;

/**
 * Server → every surface: `chatId`'s draft changed. `updatedAt` (server
 * receipt time) is the newest-write-wins clock: a surface with its OWN newer
 * unsent edit compares this against the local edit's own stamp and drops the
 * echo rather than clobbering what's under the cursor. Never sent with empty
 * text — an emptied composer is `composer_draft.cleared`, not this with `''`.
 */
export const ComposerDraftUpdatedEvent = z
  .object({
    type: z.literal('composer_draft.updated'),
    chatId: z.string().min(1),
    text: z.string().min(1),
    updatedAt: z.number(),
    /** Sent only to the surface whose write lost to a newer edit: this is what the server holds in its place. The value is the `at` of the write it answers, so the surface can tell it from a newer edit it has made since. */
    instead: z.number().int().positive().optional(),
    /** The surface whose write this is, so that surface can tell its own echo from another's: a clock cannot, across a slow link. Absent for a change the server made itself. */
    from: z.string().min(1).optional(),
  })
  .strict();
export type ComposerDraftUpdatedEvent = z.infer<typeof ComposerDraftUpdatedEvent>;

/**
 * Server → every surface: `chatId`'s draft is gone — it was sent, emptied
 * back out, or the chat was deleted. `updatedAt` is the same newest-write-wins
 * stamp as `composer_draft.updated`.
 */
export const ComposerDraftClearedEvent = z
  .object({
    type: z.literal('composer_draft.cleared'),
    chatId: z.string().min(1),
    updatedAt: z.number(),
    /** Sent only to the surface whose write lost to a newer edit: this is what the server holds in its place. The value is the `at` of the write it answers, so the surface can tell it from a newer edit it has made since. */
    instead: z.number().int().positive().optional(),
    /** The surface whose write this is, so that surface can tell its own echo from another's: a clock cannot, across a slow link. Absent for a change the server made itself. */
    from: z.string().min(1).optional(),
  })
  .strict();
export type ComposerDraftClearedEvent = z.infer<typeof ComposerDraftClearedEvent>;

/**
 * Server → surface, once, right after `auth.ok`: every draft the account
 * currently has. Composer drafts are account-wide, not per-host, so unlike
 * `folders.list` this is sent once per connection rather than once per
 * registered host.
 */
export const ComposerDraftListEvent = z
  .object({
    type: z.literal('composer_draft.list'),
    drafts: z.array(
      z.object({ chatId: z.string().min(1), text: z.string().min(1), updatedAt: z.number() }),
    ),
  })
  .strict();
export type ComposerDraftListEvent = z.infer<typeof ComposerDraftListEvent>;

/**
 * Server → every surface: `chatId`'s draft ATTACHMENTS changed — the whole
 * current list, since an add/remove race between two surfaces is resolved by
 * whichever write reaches the server last, not by merging deltas. Sent as a
 * side effect of the upload/delete REST routes (`POST`/`DELETE
 * /api/chats/:chatId/attachment(/:id)`) — uploading is already an HTTP call,
 * so registering the file on the draft happens in the same request. An empty
 * list means the draft holds no attachments. `updatedAt` is the same
 * newest-write-wins clock as `composer_draft.updated`, kept on its own axis:
 * an attachment change never stamps over (or is stamped over by) a text edit.
 * Text and attachments are independent: `composer_draft.cleared` clears the
 * text only.
 */
export const ComposerDraftAttachmentsChangedEvent = z
  .object({
    type: z.literal('composer_draft.attachments_changed'),
    chatId: z.string().min(1),
    attachments: z.array(DraftAttachmentRef),
    updatedAt: z.number(),
  })
  .strict();
export type ComposerDraftAttachmentsChangedEvent = z.infer<
  typeof ComposerDraftAttachmentsChangedEvent
>;

/**
 * Server → surface, once, right after `auth.ok` and after `composer_draft.
 * list`: every composer draft that holds attachments. Separate from the text
 * snapshot so a draft with a file but no text (which `composer_draft.list`
 * cannot carry) still reaches a surface that was away.
 */
export const ComposerDraftAttachmentsListEvent = z
  .object({
    type: z.literal('composer_draft.attachments_list'),
    drafts: z.array(
      z.object({
        chatId: z.string().min(1),
        attachments: z.array(DraftAttachmentRef).min(1),
        updatedAt: z.number(),
      }),
    ),
  })
  .strict();
export type ComposerDraftAttachmentsListEvent = z.infer<typeof ComposerDraftAttachmentsListEvent>;

/**
 * Where on the app a surface is looking — the pages that exist on every
 * surface. `seq` is the message at the top edge of an open chat's transcript;
 * absent means "at the latest message".
 */
export const ViewPage = z.enum(['chat', 'jobs', 'job', 'pads', 'pad', 'settings']);
export type ViewPage = z.infer<typeof ViewPage>;

/**
 * Surface → server: the page and position the user is on right now (spec/05
 * § Handover). Sent debounced by a foregrounded surface. The server stamps the
 * surface id and receipt time and keeps one account-wide position.
 */
export const ViewPositionSetEvent = z
  .object({
    type: z.literal('view_position.set'),
    page: ViewPage,
    id: z.string().min(1).optional(),
    seq: z.number().int().nonnegative().optional(),
  })
  .strict();
export type ViewPositionSetEvent = z.infer<typeof ViewPositionSetEvent>;

/**
 * Server → every surface: the account's current position, and which surface
 * reported it. Sent on connect and after every `view_position.set` that moved
 * it. A surface applies another's only while the user is not using it, so a
 * handover never moves a screen under a hand.
 */
export const ViewPositionUpdatedEvent = z
  .object({
    type: z.literal('view_position.updated'),
    page: ViewPage,
    id: z.string().min(1).optional(),
    seq: z.number().int().nonnegative().optional(),
    surfaceId: z.string().min(1),
    /** The kind of surface that reported it (`desktop`, `web`, `mobile`), for "Continue from …". */
    surfaceKind: z.string().min(1).optional(),
    updatedAt: z.number(),
  })
  .strict();
export type ViewPositionUpdatedEvent = z.infer<typeof ViewPositionUpdatedEvent>;

/** Which chats the list shows: everything, the Unread queue, or one state. */
export const ListFilter = z.enum(['all', 'unread', 'ready', 'working', 'waiting', 'failed']);
export type ListFilter = z.infer<typeof ListFilter>;

/** How the list's active chats are grouped. */
export const ListGrouping = z.enum(['project', 'status', 'tasks']);
export type ListGrouping = z.infer<typeof ListGrouping>;

/** How chats order within a group (spec/14 § Sidebar ordering). */
export const ListChatSort = z.enum(['recent', 'created', 'name', 'manual']);
export type ListChatSort = z.infer<typeof ListChatSort>;

/** How the groups order; `same-as-chats` follows `ListChatSort`. */
export const ListGroupSort = z.enum(['recent', 'created', 'name', 'manual', 'same-as-chats']);
export type ListGroupSort = z.infer<typeof ListGroupSort>;

/**
 * How the chat list is shown, one choice for the whole account so every
 * surface opens on the same view (spec/05 § List view).
 */
export const ListView = z
  .object({
    filter: ListFilter,
    grouping: ListGrouping,
    chatSort: ListChatSort,
    groupSort: ListGroupSort,
  })
  .strict();
export type ListView = z.infer<typeof ListView>;

/** A surface's own copy: the last view, and the changes the server has not yet answered with. */
export const ListViewStored = z.object({ view: ListView, owed: ListView.partial() }).strict();
export type ListViewStored = z.infer<typeof ListViewStored>;

export const DEFAULT_LIST_VIEW: ListView = {
  filter: 'all',
  grouping: 'project',
  chatSort: 'recent',
  groupSort: 'same-as-chats',
};

/** Surface → server: the parts of the list view the user just changed. */
export const ListViewSetEvent = z
  .object({
    type: z.literal('list_view.set'),
    filter: ListFilter.optional(),
    grouping: ListGrouping.optional(),
    chatSort: ListChatSort.optional(),
    groupSort: ListGroupSort.optional(),
  })
  .strict();
export type ListViewSetEvent = z.infer<typeof ListViewSetEvent>;

/** Server → every surface: the account's list view, on connect and after every change. */
export const ListViewUpdatedEvent = z
  .object({
    type: z.literal('list_view.updated'),
    filter: ListFilter,
    grouping: ListGrouping,
    chatSort: ListChatSort,
    groupSort: ListGroupSort,
  })
  .strict();
export type ListViewUpdatedEvent = z.infer<typeof ListViewUpdatedEvent>;

/**
 * A not-yet-sent NEW chat (spec/14 § New chat drafts): folder + host + model
 * + text. Server-owned exactly like composer drafts — one account-wide set,
 * so a draft typed on one surface is listed and deletable from every other.
 */
export const NewChatDraftBody = z
  .object({
    id: z.string().min(1),
    folder: z.string(),
    hostId: z.string().min(1).optional(),
    text: z.string(),
    model: z.string().min(1).optional(),
    /**
     * spec/04 § Provider switches — the chat this draft continues. Set by the
     * server when it drafts a linked chat (a provider switch, a move to
     * another host, or a chat whose provider session is gone); sending the
     * draft spawns the chat with it, which links the two.
     */
    continuedFrom: z.string().min(1).optional(),
  })
  .strict();
export type NewChatDraftBody = z.infer<typeof NewChatDraftBody>;

// ---- Tasks (spec/04 § Tasks, spec/03 § Tasks) — server-owned, never relayed to a host ----

const TaskName = z.string().trim().min(1).max(200);

/** An area: a named heading tasks sit under. */
export const TaskArea = z.object({ id: z.string().min(1), name: TaskName }).strict();
export type TaskArea = z.infer<typeof TaskArea>;

/** An open task and the chats filed under it, in display order. */
export const TaskItem = z
  .object({
    id: z.string().min(1),
    areaId: z.string().min(1),
    name: TaskName,
    chatIds: z.array(z.string().min(1)),
  })
  .strict();
export type TaskItem = z.infer<typeof TaskItem>;

/** Server → surfaces: the whole open list, on connect and after every change. */
export const TasksStateEvent = z
  .object({
    type: z.literal('tasks.state'),
    areas: z.array(TaskArea),
    tasks: z.array(TaskItem),
    /** Set when `tasks.json` could not be read; the lists are then empty. */
    loadError: z.string().optional(),
  })
  .strict();
export type TasksStateEvent = z.infer<typeof TasksStateEvent>;

const TASK_EDIT_OPS = [
  z.object({ kind: z.literal('area.create'), id: z.string().min(1), name: TaskName }).strict(),
  z.object({ kind: z.literal('area.rename'), id: z.string().min(1), name: TaskName }).strict(),
  z.object({ kind: z.literal('area.delete'), id: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('task.create'),
      id: z.string().min(1),
      areaId: z.string().min(1),
      name: TaskName,
    })
    .strict(),
  z.object({ kind: z.literal('task.rename'), id: z.string().min(1), name: TaskName }).strict(),
  z
    .object({ kind: z.literal('task.move'), id: z.string().min(1), areaId: z.string().min(1) })
    .strict(),
  z.object({ kind: z.literal('task.delete'), id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('task.complete'), id: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('chat.assign'),
      chatId: z.string().min(1),
      taskId: z.string().min(1).nullable(),
    })
    .strict(),
] as const;
const TASK_PLACE_OPS = [
  /** Put a task in `areaId` just before `beforeId` (a task there), or last when null. */
  z
    .object({
      kind: z.literal('task.place'),
      id: z.string().min(1),
      areaId: z.string().min(1),
      beforeId: z.string().min(1).nullable(),
    })
    .strict(),
  /** Put an area just before `beforeId`, or last when null. */
  z
    .object({
      kind: z.literal('area.place'),
      id: z.string().min(1),
      beforeId: z.string().min(1).nullable(),
    })
    .strict(),
] as const;
/** An edit that travels in `tasks.op`. */
export const TaskEditOp = z.discriminatedUnion('kind', [...TASK_EDIT_OPS]);
export type TaskEditOp = z.infer<typeof TaskEditOp>;
/**
 * A reorder. It travels in its own `tasks.place` frame: an unknown op inside `tasks.op` would close the socket.
 */
export const TaskPlaceOp = z.discriminatedUnion('kind', [...TASK_PLACE_OPS]);
export type TaskPlaceOp = z.infer<typeof TaskPlaceOp>;
/** Any change to the list, whichever frame carries it. */
export const TaskOp = z.discriminatedUnion('kind', [...TASK_EDIT_OPS, ...TASK_PLACE_OPS]);
export type TaskOp = z.infer<typeof TaskOp>;

/** Surface → server: one change to the list. */
export const TasksOpEvent = z.object({ type: z.literal('tasks.op'), op: TaskEditOp }).strict();
export type TasksOpEvent = z.infer<typeof TasksOpEvent>;

/** Surface → server: move a task or an area. */
export const TasksPlaceEvent = z
  .object({ type: z.literal('tasks.place'), op: TaskPlaceOp })
  .strict();
export type TasksPlaceEvent = z.infer<typeof TasksPlaceEvent>;

/** The frame that carries `op`. */
export function taskOpFrame(op: TaskOp): TasksOpEvent | TasksPlaceEvent {
  return op.kind === 'task.place' || op.kind === 'area.place'
    ? { type: 'tasks.place', op }
    : { type: 'tasks.op', op };
}

/** Surface → server: this new-chat draft now looks like `draft`. Whitespace-only text is a remove. */
export const NewChatDraftSetEvent = z
  .object({
    type: z.literal('new_chat_draft.set'),
    draft: NewChatDraftBody,
    /**
     * When the person made this edit (the surface's clock) and what that clock read as the frame left, so the server
     * can place the edit on its own clock whatever the surface's clock says; the newest edit wins, not the last to
     * arrive. Both or neither; a surface that sends neither is taken as editing when the write arrives.
     */
    at: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type NewChatDraftSetEvent = z.infer<typeof NewChatDraftSetEvent>;

/** Surface → server: drop the new-chat draft `id` (discarded, or consumed by its first send). */
export const NewChatDraftRemoveEvent = z
  .object({
    type: z.literal('new_chat_draft.remove'),
    id: z.string().min(1),
    /**
     * When the person made this edit (the surface's clock) and what that clock read as the frame left, so the server
     * can place the edit on its own clock whatever the surface's clock says; the newest edit wins, not the last to
     * arrive. Both or neither; a surface that sends neither is taken as editing when the write arrives.
     */
    at: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type NewChatDraftRemoveEvent = z.infer<typeof NewChatDraftRemoveEvent>;

/** Server → every surface: a new-chat draft changed. `updatedAt` is the server receipt time. */
export const NewChatDraftUpdatedEvent = z
  .object({
    type: z.literal('new_chat_draft.updated'),
    draft: NewChatDraftBody.extend({ text: z.string().min(1) }),
    updatedAt: z.number(),
    /** Sent only to the surface whose write lost to a newer edit: this is what the server holds in its place. The value is the `at` of the write it answers, so the surface can tell it from a newer edit it has made since. */
    instead: z.number().int().positive().optional(),
    /** The surface whose write this is, so that surface can tell its own echo from another's: a clock cannot, across a slow link. Absent for a change the server made itself. */
    from: z.string().min(1).optional(),
  })
  .strict();
export type NewChatDraftUpdatedEvent = z.infer<typeof NewChatDraftUpdatedEvent>;

/** Server → every surface: the new-chat draft `id` is gone. */
export const NewChatDraftRemovedEvent = z
  .object({
    type: z.literal('new_chat_draft.removed'),
    id: z.string().min(1),
    updatedAt: z.number(),
    /** Sent only to the surface whose write lost to a newer edit: this is what the server holds in its place. The value is the `at` of the write it answers, so the surface can tell it from a newer edit it has made since. */
    instead: z.number().int().positive().optional(),
    /** The surface whose write this is, so that surface can tell its own echo from another's: a clock cannot, across a slow link. Absent for a change the server made itself. */
    from: z.string().min(1).optional(),
  })
  .strict();
export type NewChatDraftRemovedEvent = z.infer<typeof NewChatDraftRemovedEvent>;

/** Server → surface, once after `auth.ok`: every new-chat draft the account has (always sent, even empty, so a surface drops drafts deleted while it was away). */
export const NewChatDraftListEvent = z
  .object({
    type: z.literal('new_chat_draft.list'),
    drafts: z.array(NewChatDraftBody.extend({ text: z.string().min(1), updatedAt: z.number() })),
  })
  .strict();
export type NewChatDraftListEvent = z.infer<typeof NewChatDraftListEvent>;

/**
 * Server → every surface: new-chat draft `id`'s ATTACHMENTS changed — the
 * whole current list, same reasoning as `composer_draft.attachments_changed`.
 * Sent as a side effect of the upload/delete REST routes (`POST`/`DELETE
 * /api/new-chat-drafts/:draftId/attachment(/:id)`). Independent of the draft's
 * text: `new_chat_draft.removed` drops the whole draft, attachments included
 * (and is followed by an empty `attachments_changed`).
 */
export const NewChatDraftAttachmentsChangedEvent = z
  .object({
    type: z.literal('new_chat_draft.attachments_changed'),
    id: z.string().min(1),
    attachments: z.array(DraftAttachmentRef),
    updatedAt: z.number(),
  })
  .strict();
export type NewChatDraftAttachmentsChangedEvent = z.infer<
  typeof NewChatDraftAttachmentsChangedEvent
>;

/** Server → surface, once after `auth.ok`: every new-chat draft that holds attachments (see `composer_draft.attachments_list`). */
export const NewChatDraftAttachmentsListEvent = z
  .object({
    type: z.literal('new_chat_draft.attachments_list'),
    drafts: z.array(
      z.object({
        id: z.string().min(1),
        attachments: z.array(DraftAttachmentRef).min(1),
        updatedAt: z.number(),
      }),
    ),
  })
  .strict();
export type NewChatDraftAttachmentsListEvent = z.infer<typeof NewChatDraftAttachmentsListEvent>;

/** Surface → host: start, pause, resume or end the meeting in a chat, or `delete` an ended one (the host answers `meeting.state` with `null`). */
export const MeetingControlRequestEvent = z
  .object({
    type: z.literal('meeting.control_request'),
    chatId: z.string().min(1),
    action: z.enum(['start', 'pause', 'resume', 'end', 'tune', 'name_voice', 'delete']),
    /** With `start` and `tune`: how often the notes update. */
    settings: MeetingSettings.optional(),
    /** With `name_voice`: which `them` voice, and the name to show for it. */
    voice: z.number().int().min(1).optional(),
    name: z.string().trim().min(1).max(60).optional(),
    /**
     * With `end`: the clips this surface still held when it ended, as inclusive ranges of clip numbers per
     * `capture/lane`. The notes are finished once the host holds them all, however long that takes; sent again with a
     * shorter list (some were let go), it replaces the first.
     */
    held: z
      .record(z.string(), z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])))
      .optional(),
    /** With `end` and `held`: which device holds them, so the meeting can say what its notes are waiting for. */
    device: z.string().min(1).optional(),
    /**
     * With `start`, `pause`, `resume` and `end`: when the person pressed it (the surface's clock) and what that clock
     * said as the frame was sent. A control that waited in the outbox takes effect when it was pressed, read on the
     * host's clock by the difference, as a clip's capture time is. Both or neither.
     */
    at: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type MeetingControlRequestEvent = z.infer<typeof MeetingControlRequestEvent>;

/** Surface → host: ask for the chat's meeting (answered by `meeting.state`). */
export const MeetingGetRequestEvent = z
  .object({ type: z.literal('meeting.get_request'), chatId: z.string().min(1) })
  .strict();
export type MeetingGetRequestEvent = z.infer<typeof MeetingGetRequestEvent>;

/** Surface → host: read the clips the host holds whose words are not in the record yet (`MeetingState.audio.failed`). */
export const MeetingAudioRetryRequestEvent = z
  .object({ type: z.literal('meeting.audio_retry_request'), chatId: z.string().min(1) })
  .strict();
export type MeetingAudioRetryRequestEvent = z.infer<typeof MeetingAudioRetryRequestEvent>;

/** Surface → host: one clip of meeting audio (16 kHz mono PCM16 WAV). */
export const MeetingAudioEvent = z
  .object({
    type: z.literal('meeting.audio'),
    chatId: z.string().min(1),
    source: z.enum(['mic', 'system']),
    audioBase64: z.string().min(1),
    /** Who was lit up as the active speaker during this system clip, when the shell could tell. */
    speakerName: z.string().min(1).optional(),
    /** Which device is sending the audio, e.g. "Chrome on a Mac"; other surfaces name it as where the meeting is listening. */
    device: z.string().min(1).optional(),
    /**
     * A clip the surface keeps until the host holds it: which run of the microphone, its number in that run's lane
     * (from 0, no gaps), when it was captured, and what the surface's clock said as it sent it (the host reads the
     * difference from its own clock, so a surface whose clock is wrong still puts the clip in the right place).
     * Sent again under the same capture, lane and number, it is the same clip. All four or none.
     */
    capture: z.string().min(1).optional(),
    seq: z.number().int().min(0).optional(),
    capturedAt: z.number().int().positive().optional(),
    sentAt: z.number().int().positive().optional(),
  })
  .strict();
export type MeetingAudioEvent = z.infer<typeof MeetingAudioEvent>;

/**
 * Surface → host: act on an action row. `do` runs an agent action in a linked
 * chat, `chat` starts a chat on one of Tom's own, `dismiss` drops any of them,
 * `done` ticks one off and `reopen` unticks it. `owner` reassigns someone
 * else's action (a speaker's name or `Everyone`); `assign` hands it to anyone,
 * Tom or the agent included; `title` rewrites it; `add` makes a new one (no
 * `actionId`). `agentRuns` is the retired "agent does its own actions" switch:
 * only `false` is accepted. Exactly one of these is given.
 */
export const MeetingActionRequestEvent = z
  .object({
    type: z.literal('meeting.action_request'),
    chatId: z.string().min(1),
    actionId: z.string().min(1).optional(),
    decision: z.enum(['do', 'chat', 'dismiss', 'done', 'reopen']).optional(),
    owner: z.string().min(1).optional(),
    assign: z
      .object({ kind: MeetingActionKind, owner: z.string().trim().min(1).max(60).optional() })
      .strict()
      .optional(),
    title: z.string().trim().min(1).max(300).optional(),
    add: z
      .object({
        title: z.string().trim().min(1).max(300),
        kind: MeetingActionKind,
        owner: z.string().trim().min(1).max(60).optional(),
      })
      .strict()
      .optional(),
    agentRuns: z.boolean().optional(),
  })
  .strict();
export type MeetingActionRequestEvent = z.infer<typeof MeetingActionRequestEvent>;

/** Surface → host: the user edited the points panel (edit a point or bullet, insert a point). */
export const MeetingNotesRequestEvent = z
  .object({
    type: z.literal('meeting.notes_request'),
    chatId: z.string().min(1),
    edit: MeetingNotesOp,
  })
  .strict();
export type MeetingNotesRequestEvent = z.infer<typeof MeetingNotesRequestEvent>;

/** Surface → host: the "Research as we go" checkbox. */
export const MeetingResearchRequestEvent = z
  .object({
    type: z.literal('meeting.research_request'),
    chatId: z.string().min(1),
    on: z.boolean(),
  })
  .strict();
export type MeetingResearchRequestEvent = z.infer<typeof MeetingResearchRequestEvent>;

/** Surface → host: the user's My notes text, replacing what was stored. */
export const MeetingMyNotesRequestEvent = z
  .object({
    type: z.literal('meeting.my_notes_request'),
    chatId: z.string().min(1),
    text: z.string().max(100_000),
  })
  .strict();
export type MeetingMyNotesRequestEvent = z.infer<typeof MeetingMyNotesRequestEvent>;

/** Surface → host: edit the final write-up (`writeup` replaces it) or write it again (`regenerate`). Exactly one. */
export const MeetingWriteupRequestEvent = z
  .object({
    type: z.literal('meeting.writeup_request'),
    chatId: z.string().min(1),
    writeup: MeetingWriteup.optional(),
    regenerate: z.literal(true).optional(),
  })
  .strict();
export type MeetingWriteupRequestEvent = z.infer<typeof MeetingWriteupRequestEvent>;

/** Host → surfaces: the chat's full meeting state (`null` = no meeting). */
export const MeetingStateEvent = z
  .object({
    type: z.literal('meeting.state'),
    chatId: z.string().min(1),
    meeting: MeetingState.nullable(),
  })
  .strict();
export type MeetingStateEvent = z.infer<typeof MeetingStateEvent>;

export const ChatPinRequestEvent = z
  .object({
    type: z.literal('chat.pin_request'),
    chatId: z.string().min(1),
    pinned: z.boolean(),
  })
  .strict();
export type ChatPinRequestEvent = z.infer<typeof ChatPinRequestEvent>;

export const ChatArchiveRequestEvent = z
  .object({
    type: z.literal('chat.archive_request'),
    chatId: z.string().min(1),
    archived: z.boolean(),
  })
  .strict();
export type ChatArchiveRequestEvent = z.infer<typeof ChatArchiveRequestEvent>;

/**
 * Surface → host: turn a special thread on/off (spec/06 § Disabled). The
 * real "off" switch for Manager, since `chat.archive_request`
 * is refused for them.
 */
export const ChatDisableRequestEvent = z
  .object({
    type: z.literal('chat.disable_request'),
    chatId: z.string().min(1),
    disabled: z.boolean(),
  })
  .strict();
export type ChatDisableRequestEvent = z.infer<typeof ChatDisableRequestEvent>;

/**
 * Server → host: rotate a special thread's underlying session (spec/06 §
 * Session rotation). Fire-and-forget, same shape as the other chat request
 * events — the host refuses one mid-turn; the refusal is logged host-side and
 * the scheduler simply tries again on its next cycle.
 */
export const ChatRotateRequestEvent = z
  .object({
    type: z.literal('chat.rotate_request'),
    chatId: z.string().min(1),
    /**
     * Retired: a host ignores it. Always sent as `false`, because an older host
     * quotes recent messages into the fresh session without it.
     */
    carry: z.boolean().optional(),
  })
  .strict();
export type ChatRotateRequestEvent = z.infer<typeof ChatRotateRequestEvent>;

/**
 * One finished chat the server asks the Manager's home host to tell the
 * Manager about (spec/06 § Finished chats). State only: the host reads the
 * chat's last reply from the record itself, locally or across hosts.
 */
export const ManagerFinishedChat = z
  .object({
    chatId: z.string().min(1),
    hostId: z.string().min(1),
    /**
     * The chat's host as the user named it, for the note. Absent when the
     * server knows no name for the host.
     */
    hostName: z.string().min(1).optional(),
    folder: z.string().min(1),
    name: z.string(),
  })
  .strict();
export type ManagerFinishedChat = z.infer<typeof ManagerFinishedChat>;

/**
 * Server → Manager host: deliver these finished chats to the Manager as one
 * turn (spec/06 § Finished chats). `windowMinutes` is the batch interval the
 * turn's line names; absent for a chat sent as it finished.
 */
export const ManagerFinishedRunEvent = z
  .object({
    type: z.literal('manager.finished_run'),
    runId: z.string().min(1),
    chats: z.array(ManagerFinishedChat).min(1),
    windowMinutes: z.number().int().positive().optional(),
  })
  .strict();
export type ManagerFinishedRunEvent = z.infer<typeof ManagerFinishedRunEvent>;

/** Manager host → server: a finished-chats delivery is done (or why it could not be). */
export const ManagerFinishedResultEvent = z
  .object({
    type: z.literal('manager.finished_result'),
    runId: z.string().min(1),
    delivered: z.number().int().nonnegative(),
    error: z.string().min(1).optional(),
    /**
     * With `error`: the host wrote the failure in the Manager's thread, so the
     * server need not tell the user another way.
     */
    recorded: z.boolean().optional(),
  })
  .strict();
export type ManagerFinishedResultEvent = z.infer<typeof ManagerFinishedResultEvent>;

/**
 * Surface → host snooze / unsnooze (spec/04 § Snooze). `snoozedUntil` is an
 * ABSOLUTE ms epoch (presets are resolved surface-side — a relative delta would
 * drift while the event is in flight); `null` unsnoozes. A timestamp in the past
 * is rejected by the host (NO FALLBACK — the caller is not given "now").
 */
export const ChatSnoozeRequestEvent = z
  .object({
    type: z.literal('chat.snooze_request'),
    chatId: z.string().min(1),
    snoozedUntil: z.number().int().nullable(),
    /** The set this snooze belongs to (one id per user action); the host makes one if absent. */
    setId: z.string().min(1).optional(),
  })
  .strict();
export type ChatSnoozeRequestEvent = z.infer<typeof ChatSnoozeRequestEvent>;

/**
 * Surface → host: the user has opened a chat that is showing Back (spec/04 §
 * Snooze). The host clears the Back state for the chat's whole set.
 */
export const ChatSnoozeBackClearRequestEvent = z
  .object({
    type: z.literal('chat.snooze_back_clear_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatSnoozeBackClearRequestEvent = z.infer<typeof ChatSnoozeBackClearRequestEvent>;

/**
 * Server → host: the user is done with the chat's reports (spec/09 § `patch_report`, Done).
 * The host clears a declared `report` status as if the chat had been opened. Sent by the
 * server when a report is marked done; an older host drops it quietly.
 */
export const ChatReportSeenRequestEvent = z
  .object({
    type: z.literal('chat.report_seen_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatReportSeenRequestEvent = z.infer<typeof ChatReportSeenRequestEvent>;

/** One open report, as `reports.state` carries it (spec/01 § Reports). */
export const ReportView = z
  .object({
    id: z.string().min(1),
    chatId: z.string().min(1),
    title: z.string().min(1),
    body: z.string(),
    createdAt: z.number().int(),
    doneAt: z.number().int().optional(),
  })
  .strict();
export type ReportView = z.infer<typeof ReportView>;

/** Server → surfaces: the open reports, newest first, on connect and after every change. */
export const ReportsStateEvent = z
  .object({
    type: z.literal('reports.state'),
    open: z.array(ReportView),
    /** Set when a report file could not be read; it names the file. */
    loadError: z.string().optional(),
  })
  .strict();
export type ReportsStateEvent = z.infer<typeof ReportsStateEvent>;

/**
 * Surface → host hide / show (spec/04 § Hidden). `hidden: false` is the
 * Hidden section's Show — the chat moves into the active list without anything
 * being sent to it. Refused for special threads and for archived chats (an
 * archived chat is stopped, and hidden is a state of running).
 */
export const ChatHideRequestEvent = z
  .object({
    type: z.literal('chat.hide_request'),
    chatId: z.string().min(1),
    hidden: z.boolean(),
  })
  .strict();
export type ChatHideRequestEvent = z.infer<typeof ChatHideRequestEvent>;

/**
 * Surface → host soft-delete / restore (spec/04 § Lifecycle, spec/14 § Chat
 * lifecycle). `deleted: true` moves the chat to status `deleted` (it leaves the
 * active list into the sidebar's _Deleted_ section); `deleted: false` restores
 * it back to `active`. Recoverable — the on-disk transcript is untouched.
 */
export const ChatDeleteRequestEvent = z
  .object({
    type: z.literal('chat.delete_request'),
    chatId: z.string().min(1),
    deleted: z.boolean(),
  })
  .strict();
export type ChatDeleteRequestEvent = z.infer<typeof ChatDeleteRequestEvent>;

/**
 * Surface → host set-goals (patch/todo.md — `/goal`). Replaces the chat's goal
 * set with `goals` (`null` clears it). The host persists it to meta.json and
 * echoes a `chat.state` carrying `goalSet`, so every surface shows it at the top
 * of the chat. Mirrors the pin/archive request shape.
 */
export const ChatGoalRequestEvent = z
  .object({
    type: z.literal('chat.goal_request'),
    chatId: z.string().min(1),
    goals: GoalSetInput.nullable(),
    /** An agent asked for this, not a person. A server too old to say so leaves it out. */
    origin: z.literal('machine').optional(),
  })
  .strict();
export type ChatGoalRequestEvent = z.infer<typeof ChatGoalRequestEvent>;

/**
 * Surface → host set-task-list (spec/02 § Task list). Carries the WHOLE list,
 * not a delta — the host adopts it wholesale, echoes a `chat.state` carrying
 * `todos`, and tells the agent about the edit on its next turn (the agent's own
 * TodoWrite state cannot be written from outside). Mirrors the goal request shape.
 */
export const ChatTodosRequestEvent = z
  .object({
    type: z.literal('chat.todos_request'),
    chatId: z.string().min(1),
    todos: z.array(TodoItem),
    /** An agent asked for this, not a person. A server too old to say so leaves it out. */
    origin: z.literal('machine').optional(),
  })
  .strict();
export type ChatTodosRequestEvent = z.infer<typeof ChatTodosRequestEvent>;

/**
 * Surface → host: the user settled an open decision card (spec/09 § `patch_decide`).
 * Sent over REST; the host answers by re-emitting `chat.state` without the card.
 */
export const ChatDecisionRequestEvent = z
  .object({
    type: z.literal('chat.decision_request'),
    chatId: z.string().min(1),
    decisionId: z.string().min(1),
    /** The chat whose agent settled it for the person, who approved that. Absent: the person did. */
    from: ChatSender.optional(),
  })
  .merge(DecisionAction)
  .strict();
export type ChatDecisionRequestEvent = z.infer<typeof ChatDecisionRequestEvent>;

/**
 * Surface → host: a person trusts the chat's folder (spec/04 § Folder trust).
 * Sent over REST by a surface only, never accepted on a socket or from a host.
 * The host names the folder from the chat, and answers with `chat.state`
 * carrying `folderUntrusted: false`, or `chat.error` `folder_trust_failed`.
 */
export const ChatTrustFolderRequestEvent = z
  .object({
    type: z.literal('chat.trust_folder_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatTrustFolderRequestEvent = z.infer<typeof ChatTrustFolderRequestEvent>;

/**
 * Server → host: a person took back what they allowed a chat with one answer (spec/10 § Asking a person), for a
 * request the host decides (the files group). `requestId` is the request whose answer granted it. Sent only when
 * a person's app asks the server to; never accepted from a surface, an agent or a host.
 */
export const ChatLevelUndoEvent = z
  .object({
    type: z.literal('chat.level_undo'),
    chatId: z.string().min(1),
    requestId: z.string().min(1),
  })
  .strict();
export type ChatLevelUndoEvent = z.infer<typeof ChatLevelUndoEvent>;

/**
 * Surface → host: a person untrusts the chat's folder, under the same rules as
 * `chat.trust_folder_request`. The host answers with `chat.state`, or
 * `chat.error` `folder_untrust_failed`.
 */
export const ChatUntrustFolderRequestEvent = z
  .object({
    type: z.literal('chat.untrust_folder_request'),
    chatId: z.string().min(1),
  })
  .strict();
export type ChatUntrustFolderRequestEvent = z.infer<typeof ChatUntrustFolderRequestEvent>;

/**
 * Surface → host rename (spec/04 § Name). Sets the chat's name to `name`; a
 * `null` clears it so the surface falls back to the folder-derived label. The
 * host trims it, persists to meta.json and echoes a `chat.state` carrying
 * `name`. Mirrors the goal request shape.
 */
export const ChatRenameRequestEvent = z
  .object({
    type: z.literal('chat.rename_request'),
    chatId: z.string().min(1),
    name: z.string().nullable(),
  })
  .strict();
export type ChatRenameRequestEvent = z.infer<typeof ChatRenameRequestEvent>;

/**
 * Surface → host set-reminder (patch/todo.md — Reminders). Sets the chat's
 * reminder to `reminder` (a `null` clears it). The host persists it to
 * meta.json and echoes a `chat.state` carrying `reminder`, so every surface
 * shows the reminder at the top of the chat. Mirrors the goal request shape.
 */
export const ChatReminderRequestEvent = z
  .object({
    type: z.literal('chat.reminder_request'),
    chatId: z.string().min(1),
    reminder: z.string().nullable(),
    /** How often to re-inject it into the agent; `null`/absent = banner only. */
    every: ReminderEvery.nullable().optional(),
  })
  .strict();
export type ChatReminderRequestEvent = z.infer<typeof ChatReminderRequestEvent>;

/**
 * Surface → host arm/cancel a self-wake LOOP (`02-host.md` § Self-wake).
 * `/loop <interval> <message>` typed in the composer reaches the SAME
 * underlying scheduler the agent's `patch_loop` tool call reaches, just from a
 * surface instead of from the model — unlike `/goal`/`/remind`, which are pure
 * user-owned banner state with no agent-tool equivalent, a loop needs to land
 * on the real `WakeScheduler` record, so this carries through to
 * `daemon.wakes.schedule`/`cancel` exactly like the MCP path.
 * `loop: null` cancels the chat's pending wake (loop or plain one-shot — same
 * one-record-per-chat slot, `02-host.md` § Self-wake); otherwise `every` is
 * the recurring interval in duration-string form (`"10m"`, `"1h30m"`, seconds
 * — the same grammar `patch_wake_me`'s `in` accepts) and `notAfter` is an
 * optional ISO-8601 validity cutoff.
 */
export const ChatLoopRequestEvent = z
  .object({
    type: z.literal('chat.loop_request'),
    chatId: z.string().min(1),
    loop: z
      .object({
        message: z.string().min(1),
        every: z.union([z.string(), z.number()]).optional(),
        /** ISO timestamp for a one-shot scheduled send (instead of `every`). */
        at: z.string().optional(),
        /** Delay before a loop's first fire (with `every`; not with `at`). */
        in: z.union([z.string(), z.number()]).optional(),
        notAfter: z.string().optional(),
      })
      .refine((l) => l.every !== undefined || l.at !== undefined, {
        message: "provide 'every' or 'at'",
      })
      .refine((l) => l.in === undefined || (l.every !== undefined && l.at === undefined), {
        message: "'in' needs 'every' and cannot be combined with 'at'",
      })
      .nullable(),
    /** An agent asked for this, not a person. A server too old to say so leaves it out. */
    origin: z.literal('machine').optional(),
  })
  .strict();
export type ChatLoopRequestEvent = z.infer<typeof ChatLoopRequestEvent>;

/**
 * Surface → host model change (spec/04 § Model). Runs the chat on `model`
 * from its NEXT turn — a turn already running is left alone, because the model
 * is read as a turn starts and every turn is its own backend call.
 *
 * `model` is REQUIRED and has no "clear" meaning, unlike `chat.settings`'
 * permission-mode override: a chat is always running on some model, so there is
 * no host default to fall back to. That difference in meaning is why this is
 * its own event rather than another optional field on `chat.settings` — one
 * frame whose absent fields meant "clear" for one setting and "unchanged" for
 * another would eventually be read wrong.
 *
 * The host answers by emitting the chat's state carrying the new `model`
 * (`ChatStateEvent.model`), which is also how every OTHER surface holding the
 * chat learns of the change.  A model the host's catalogue does not offer is
 * refused with a `chat.error` (`unknown_model`) and the chat stays on the model
 * it was on — NO FALLBACK to a near match or to the host's last-used one.
 *
 * There is deliberately no silent path for a host that does not answer:
 * the surface holds its choice as pending until a `chat.state` confirms
 * the new model, and reports a failure to confirm as an error naming the host
 * (spec/14 § Model selector). `ChatStateEvent.model` never arriving is the
 * observable signal.
 */
/**
 * spec/04 § Handoff budget — the three recoveries a failed provider switch
 * offers. `retry` runs the pending message again (re-planned, same handoff
 * key); `switch_back` returns the chat to the model it was switched from,
 * resuming that session with only the delta; `linked_chat` plans the same
 * handoff for the chat's current model, spawns a new chat seeded with it (its
 * meta records `continuedFrom`) and posts a `handoffLink` row into this one.
 * The old chat stays intact in every case.
 */
export const ChatHandoffRecoverRequestEvent = z
  .object({
    type: z.literal('chat.handoff_recover_request'),
    chatId: z.string().min(1),
    action: z.enum(['retry', 'switch_back', 'linked_chat']),
  })
  .strict();
export type ChatHandoffRecoverRequestEvent = z.infer<typeof ChatHandoffRecoverRequestEvent>;

export const ChatModelRequestEvent = z
  .object({
    type: z.literal('chat.model_request'),
    chatId: z.string().min(1),
    model: z.string().min(1),
    /**
     * Also run the turn this chat owes (parked on a limit, or failed on it) on
     * the new model, as soon as the change has landed. The out-of-usage
     * banner's "Switch to ChatGPT" sets it: the switch was made to get the
     * reply that did not come. Absent means change the model only.
     */
    retry: z.boolean().optional(),
  })
  .strict();
export type ChatModelRequestEvent = z.infer<typeof ChatModelRequestEvent>;

/**
 * Surface → host: start this chat's turns on a different shared account from
 * its NEXT turn (spec/10 § Backend credentials — preferred account). `null`
 * clears the preference, returning the chat to the account strategy. The host
 * answers by emitting the chat's state carrying the new `preferredAccountId`;
 * an id it does not hold for the chat's backend is refused `account_not_found`
 * and the chat keeps its preference — no fallback to a near match.
 */
export const ChatAccountRequestEvent = z
  .object({
    type: z.literal('chat.account_request'),
    chatId: z.string().min(1),
    preferredAccountId: z.string().min(1).nullable(),
  })
  .strict();
export type ChatAccountRequestEvent = z.infer<typeof ChatAccountRequestEvent>;

/**
 * Surface → host thinking-effort change (spec/04 § Effort) — the same shape
 * as `chat.model_request`, for Claude's effort levels. Runs the chat's NEXT
 * turn at `effort`, read fresh as that turn starts so a turn already running
 * is left alone.
 *
 * `effort` is REQUIRED but nullable: `null` is a real, requestable value —
 * "no override, let the model decide" — not "no change" (unlike
 * `chat.settings`' omitted-means-clear fields), so there is no absent case to
 * confuse it with.
 *
 * Refused with `chat.error` when the chat's current model is not on the
 * Claude backend (`effort_not_supported`) — Codex has no equivalent option.
 * The host answers with the chat's state carrying the new `effort`
 * (`ChatStateEvent.effort`), exactly as a model change is acknowledged.
 */
export const ChatEffortRequestEvent = z
  .object({
    type: z.literal('chat.effort_request'),
    chatId: z.string().min(1),
    effort: EffortLevel.nullable(),
  })
  .strict();
export type ChatEffortRequestEvent = z.infer<typeof ChatEffortRequestEvent>;

/**
 * Agent browser live view and hand-off (spec/02 § Browser — Hand-off).
 *
 * `patch.browser_view.frame` (host → surfaces) is one picture of a browser tab,
 * sent while a surface is watching it. The picture, the page's address and the
 * input below travel ONLY between the host and the user's surfaces — they are
 * not tool results, so the model never sees them. Frames carry no `seq`: they
 * are live-only and never enter the chat's history.
 */
export const PatchBrowserViewFrameEvent = z
  .object({
    type: z.literal('patch.browser_view.frame'),
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    /** Base64 JPEG. */
    data: z.string().min(1),
    /** The tab's viewport in CSS pixels — the coordinate space of `patch.browser_handoff.input`. */
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    /** Address without query or fragment (they can carry authorization codes). */
    url: z.string(),
    title: z.string(),
    /** Whether the tab can go back / forward, for the view's toolbar. */
    canGoBack: z.boolean().optional(),
    canGoForward: z.boolean().optional(),
  })
  .strict();
export type PatchBrowserViewFrameEvent = z.infer<typeof PatchBrowserViewFrameEvent>;

/**
 * Surface → host: keep streaming `tabId` to the user's surfaces. Sent again
 * every few seconds while the view is open; the host stops streaming a tab
 * that has not been asked for lately, so a surface that vanished costs nothing.
 * `watch: false` stops it at once.
 */
export const PatchBrowserViewWatchEvent = z
  .object({
    type: z.literal('patch.browser_view.watch'),
    chatId: z.string().min(1),
    /** Absent: the chat's most recently opened tab. */
    tabId: z.string().min(1).optional(),
    watch: z.boolean(),
    /**
     * One open view on one surface, minted by that view. Lets the host tell a
     * large view on the phone from a preview on the desktop, so one's renewals
     * never undo the other's size.
     */
    viewerId: z.string().min(1).max(64),
    /**
     * The large view's size, in CSS pixels at the viewer's pixel ratio. Present
     * only while the tab is shown large: the host lays the page out at that size
     * and sends frames at full resolution, and puts the agent's own size back
     * when no large view asks for it. Absent: a preview, sent at the tab's size.
     */
    viewport: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        scale: z.number().positive().max(4),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchBrowserViewWatchEvent = z.infer<typeof PatchBrowserViewWatchEvent>;

/**
 * Host → surfaces: what one chat's agent browser is doing right now — whether
 * an action is running (`action`, in plain words) and which tabs the chat has
 * open, addresses without query or fragment. Sent whenever that changes, so a
 * surface can show "Browsing <site>" with Watch and Stop beside it without
 * polling. `tabs: []` and `active: false` means the chat has no browser open.
 */
export const PatchBrowserViewStatusEvent = z
  .object({
    type: z.literal('patch.browser_view.status'),
    chatId: z.string().min(1),
    active: z.boolean(),
    /** Plain-language label of the running action ("Clicking"), when active. */
    action: z.string().optional(),
    tabs: z.array(
      z
        .object({
          tabId: z.string().min(1),
          url: z.string(),
          handedOff: z.boolean(),
          /** Who is using the tab: the agent, or the user after Take over. Absent: the agent. */
          driver: z.enum(['agent', 'user']).optional(),
          /**
           * The tab's DevTools target in the Patch app, when the host on that
           * app's host keeps its browser there: the app shows the tab itself.
           */
          appTarget: z.string().min(1).optional(),
          /** Where the agent last pointed, in viewport CSS pixels, and when (ms epoch). */
          cursor: z
            .object({ x: z.number(), y: z.number(), at: z.number().int().nonnegative() })
            .strict()
            .optional(),
        })
        .strict(),
    ),
    /** When the chat's oldest open tab was opened (ms epoch): how long it has been browsing. */
    since: z.number().int().nonnegative().optional(),
  })
  .strict();
export type PatchBrowserViewStatusEvent = z.infer<typeof PatchBrowserViewStatusEvent>;

/**
 * Surface → host: the Stop beside a chat's browser view. Cancels that chat's
 * in-flight `patch_browser_*` calls (they fail with `browser_stopped`) and
 * closes its tabs. Other chats' browsers are untouched.
 */
export const PatchBrowserViewStopEvent = z
  .object({
    type: z.literal('patch.browser_view.stop'),
    chatId: z.string().min(1),
  })
  .strict();
export type PatchBrowserViewStopEvent = z.infer<typeof PatchBrowserViewStopEvent>;

export const BrowserHandoffOutcome = z.enum([
  'done',
  'cancelled',
  'timeout',
  'tab_closed',
  'callback',
]);
export type BrowserHandoffOutcome = z.infer<typeof BrowserHandoffOutcome>;

/**
 * Host → surfaces: the agent asked the user to take over a tab
 * (`status: 'waiting'`, repeated every few seconds while it waits so a surface
 * that opens the chat late still hears it), or that hand-off finished
 * (`status: 'ended'`).
 */
export const PatchBrowserHandoffStateEvent = z
  .object({
    type: z.literal('patch.browser_handoff.state'),
    chatId: z.string().min(1),
    handoffId: z.string().min(1),
    tabId: z.string().min(1),
    status: z.enum(['waiting', 'ended']),
    /** Why the agent needs the user, in the agent's words. */
    reason: z.string(),
    startedAt: z.number().int().nonnegative(),
    outcome: BrowserHandoffOutcome.optional(),
    /** A shared view for review: the agent was not blocked and still has the tab. */
    shared: z.boolean().optional(),
  })
  .strict();
export type PatchBrowserHandoffStateEvent = z.infer<typeof PatchBrowserHandoffStateEvent>;

/** Surface → host: what the user did in the live view, at viewport coordinates. */
export const BrowserHandoffInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('pointer'),
      action: z.enum(['click', 'double_click', 'right_click', 'move']),
      x: z.number(),
      y: z.number(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('scroll'),
      x: z.number(),
      y: z.number(),
      dx: z.number(),
      dy: z.number(),
    })
    .strict(),
  /** Literal text, typed into whatever has focus. Never logged. */
  z.object({ kind: z.literal('text'), text: z.string().min(1) }).strict(),
  /** A key name or chord ("Enter", "Backspace", "Control+a"). */
  z.object({ kind: z.literal('key'), key: z.string().min(1) }).strict(),
]);
export type BrowserHandoffInput = z.infer<typeof BrowserHandoffInput>;

export const PatchBrowserHandoffInputEvent = z
  .object({
    type: z.literal('patch.browser_handoff.input'),
    chatId: z.string().min(1),
    handoffId: z.string().min(1),
    input: BrowserHandoffInput,
  })
  .strict();
export type PatchBrowserHandoffInputEvent = z.infer<typeof PatchBrowserHandoffInputEvent>;

/**
 * Surface → host: the user is finished (`done`) or declines (`cancel`).
 */
export const PatchBrowserHandoffControlEvent = z
  .object({
    type: z.literal('patch.browser_handoff.control'),
    chatId: z.string().min(1),
    handoffId: z.string().min(1),
    action: z.enum(['done', 'cancel']),
  })
  .strict();
export type PatchBrowserHandoffControlEvent = z.infer<typeof PatchBrowserHandoffControlEvent>;

/** Held modifier keys on a live-view pointer or key input. */
export const BrowserViewModifier = z.enum(['Alt', 'Control', 'Meta', 'Shift']);
export type BrowserViewModifier = z.infer<typeof BrowserViewModifier>;

/**
 * What the user does in the live view (`patch.browser_view.input`), at viewport
 * CSS pixels. A superset of {@link BrowserHandoffInput}: presses and releases
 * so a drag selects text or moves a slider, held keys, the toolbar's
 * navigation, copying the page's selection out, and filling a sign-in form
 * from the surface's own fields.
 */
export const BrowserViewInput = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('pointer'),
      action: z.enum(['move', 'down', 'up', 'click', 'double_click', 'right_click']),
      x: z.number(),
      y: z.number(),
      button: z.enum(['left', 'right', 'middle']).optional(),
      /** 2 for the second press of a double click, 3 for a triple. */
      clickCount: z.number().int().min(1).max(3).optional(),
      modifiers: z.array(BrowserViewModifier).max(4).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('scroll'),
      x: z.number(),
      y: z.number(),
      dx: z.number(),
      dy: z.number(),
    })
    .strict(),
  /** Literal text, typed into whatever has focus. Never logged. */
  z.object({ kind: z.literal('text'), text: z.string().min(1) }).strict(),
  /** A key name or chord ("Enter", "Control+a"); `down`/`up` hold and release it. */
  z
    .object({
      kind: z.literal('key'),
      key: z.string().min(1),
      action: z.enum(['press', 'down', 'up']).optional(),
    })
    .strict(),
  /** The toolbar: back, forward, reload, or go to an address the user typed. */
  z
    .object({
      kind: z.literal('nav'),
      action: z.enum(['back', 'forward', 'reload', 'goto']),
      url: z.string().min(1).max(8192).optional(),
    })
    .strict(),
  /** Copy the page's selection to the user's clipboard (`patch.browser_view.clipboard`). */
  z.object({ kind: z.literal('copy') }).strict(),
  /**
   * The surface's own sign-in card (`patch.browser_view.form`): the values go
   * into the page's fields and are never logged or shown to the agent.
   */
  z
    .object({
      kind: z.literal('fill'),
      formId: z.string().min(1),
      values: z
        .array(z.object({ field: z.string().min(1), value: z.string() }).strict())
        .min(1)
        .max(8),
      submit: z.boolean(),
    })
    .strict(),
]);
export type BrowserViewInput = z.infer<typeof BrowserViewInput>;

/**
 * Surface → host: the user's input to a chat's tab, at any time — not only in
 * a hand-off. A press, a key, text or navigation also takes the tab over (the
 * agent pauses, `driver: 'user'`); moves and scrolls do not.
 */
export const PatchBrowserViewInputEvent = z
  .object({
    type: z.literal('patch.browser_view.input'),
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    input: BrowserViewInput,
  })
  .strict();
export type PatchBrowserViewInputEvent = z.infer<typeof PatchBrowserViewInputEvent>;

/**
 * Surface → host: Take over (`user`) or Hand back (`agent`). While the user
 * drives, the agent's browser tools on that tab wait; when it is handed back
 * the one that waited fails telling the agent to read the page again, since
 * the user may have changed it.
 */
export const PatchBrowserViewDriveEvent = z
  .object({
    type: z.literal('patch.browser_view.drive'),
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    driver: z.enum(['agent', 'user']),
  })
  .strict();
export type PatchBrowserViewDriveEvent = z.infer<typeof PatchBrowserViewDriveEvent>;

/**
 * Surface → host: the person typed an address into a chat's browser view that
 * has no tab yet. The host opens a tab for the chat at that address, and the
 * person is driving it from the start (the agent's browser tools on it wait
 * until they Hand back). `url` is what was typed: a bare host name is allowed.
 */
export const PatchBrowserViewOpenEvent = z
  .object({
    type: z.literal('patch.browser_view.open'),
    chatId: z.string().min(1),
    url: z.string().min(1),
  })
  .strict();
export type PatchBrowserViewOpenEvent = z.infer<typeof PatchBrowserViewOpenEvent>;

/** Host → surfaces: the page's selection, for the surface to put on the user's clipboard. */
export const PatchBrowserViewClipboardEvent = z
  .object({
    type: z.literal('patch.browser_view.clipboard'),
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    text: z.string(),
  })
  .strict();
export type PatchBrowserViewClipboardEvent = z.infer<typeof PatchBrowserViewClipboardEvent>;

/**
 * Host → surfaces: the sign-in form on a tab the agent handed to the user, so
 * a phone can show its own fields instead of a small picture of the page's.
 * Labels only, never values. `fields: []` means the page has no such form now.
 */
export const PatchBrowserViewFormEvent = z
  .object({
    type: z.literal('patch.browser_view.form'),
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    /** Changes whenever the form does (a password step after an email step). */
    formId: z.string().min(1),
    /** The site, as the user would name it ("gwr.com"). */
    site: z.string(),
    fields: z
      .array(
        z
          .object({
            field: z.string().min(1),
            label: z.string(),
            kind: z.enum(['text', 'email', 'password', 'code']),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();
export type PatchBrowserViewFormEvent = z.infer<typeof PatchBrowserViewFormEvent>;

export const SurfaceHeartbeatEvent = z
  .object({
    type: z.literal('surface.heartbeat'),
  })
  .strict();
export type SurfaceHeartbeatEvent = z.infer<typeof SurfaceHeartbeatEvent>;

// Server → surface pong for `surface.heartbeat`. Gives the surface an
// application-level liveness signal so it can detect a HALF-OPEN ("zombie")
// socket — the classic flaky-mobile / train-internet failure where TCP dies
// silently, the browser never fires `close`, `readyState` stays OPEN, and the
// surface would otherwise sit "connected" forever while nothing flows. The
// surface arms a watchdog once it has seen at least one ack (proving the server
// pongs), then force-reconnects if acks (and all other inbound traffic) stop.
export const SurfaceHeartbeatAckEvent = z
  .object({
    type: z.literal('surface.heartbeat_ack'),
  })
  .strict();
export type SurfaceHeartbeatAckEvent = z.infer<typeof SurfaceHeartbeatAckEvent>;

// ---------------------------------------------------------------------------
// Host events (spec/03 § Host events)
//
// Every host-scoped control a surface can change has a surface-originated
// frame HERE carrying `hostId` — no exceptions. A surface with no frame to
// send renders a read-only list instead, which is exactly how a host
// setting ends up changeable from the web app and not from the phone. The
// host-owned lists are therefore PAIRED: a snapshot and a change push
// outward (`folders.list` / `folders.updated`, `host.account`), and an edit
// frame inward. The folder registry was the case that was previously
// outward-only.
//
// One of these goes to the SERVER rather than to a host, because the server owns
// the registry entry rather than the host: renaming a host. The rest are
// addressed to the named host.

/** Surface → server: set a host's user-editable label. */
export const HostRenameEvent = z
  .object({
    type: z.literal('host.rename'),
    ...hostIdField,
    /**
     * Non-empty. An empty name is rejected naming the offending value rather
     * than falling back to the host hostname — a host that silently renames
     * itself back is indistinguishable from an edit that did not save.
     */
    hostName: z.string().min(1),
  })
  .strict();
export type HostRenameEvent = z.infer<typeof HostRenameEvent>;

/**
 * Server → surfaces: this host was removed from the account
 * (`DELETE /api/hosts/:hostId`). Its credential is revoked, so it cannot
 * reconnect without being paired again; a surface drops it from its host list
 * and forgets its cached `host.host` / `host.account` reports. Sent once,
 * to every connected surface; a surface that was offline learns it from the
 * next `auth.ok` roster, which no longer names the host.
 */
export const HostRemovedEvent = z
  .object({
    type: z.literal('host.removed'),
    ...hostIdField,
  })
  .strict();
export type HostRemovedEvent = z.infer<typeof HostRemovedEvent>;

/**
 * Server → every signed-in surface: a new device is asking to sign in
 * (`POST /api/auth/signin/request`). A surface shows an Allow / Deny prompt;
 * allowing reveals the code to type on the new device. `label` is what the
 * asking device called itself, `expiresAt` when the request lapses.
 */
export const SigninRequestedEvent = z
  .object({
    type: z.literal('signin.requested'),
    id: z.string().min(1),
    label: z.string(),
    expiresAt: z.number(),
  })
  .strict();
export type SigninRequestedEvent = z.infer<typeof SigninRequestedEvent>;

/** How a sign-in request ended (`signin.resolved`). */
export const SignInOutcome = z.enum(['approved', 'denied', 'signed-in', 'expired', 'superseded']);
export type SignInOutcome = z.infer<typeof SignInOutcome>;

/**
 * Server → every signed-in surface: a sign-in request was answered or lapsed,
 * so any prompt still showing for it goes away. `outcome` says how: `approved`
 * (a code was revealed; the request now waits for it), then `signed-in` once
 * the new device redeemed it, or `denied` (turned away, withdrawn or too many
 * wrong codes), `expired` or `superseded` (the device asked again). A surface
 * showing the code closes it on any outcome after `approved`, saying so on
 * `signed-in`. Absent from servers older than the field.
 */
export const SigninResolvedEvent = z
  .object({
    type: z.literal('signin.resolved'),
    id: z.string().min(1),
    outcome: SignInOutcome.optional(),
  })
  .strict();
export type SigninResolvedEvent = z.infer<typeof SigninResolvedEvent>;

/**
 * Server → every app a person drives: a device that is not yet set up to check asks to be allowed to approve
 * (spec/10 § Device check). Allowing it is a checked call.
 */
export const CheckDeviceRequestedEvent = z
  .object({
    type: z.literal('check.device_requested'),
    id: z.string().min(1),
    label: z.string(),
    kind: CheckKind,
    expiresAt: z.number(),
  })
  .strict();
export type CheckDeviceRequestedEvent = z.infer<typeof CheckDeviceRequestedEvent>;

/** Server → every app a person drives: the request was answered or lapsed, so its prompt goes. */
export const CheckDeviceResolvedEvent = z
  .object({
    type: z.literal('check.device_resolved'),
    id: z.string().min(1),
    outcome: z.enum(CHECK_OUTCOMES),
  })
  .strict();
export type CheckDeviceResolvedEvent = z.infer<typeof CheckDeviceResolvedEvent>;

/** Surface → host: the settings that stay with one host (spec/01 § Settings). */
export const HostSettingsEvent = z
  .object({
    type: z.literal('host.settings'),
    ...hostIdField,
    /** Hold system sleep off while this host is on AC power (default on). */
    keepAwakeOnAc: z.boolean().optional(),
    /** Switch one of Claude Code's MCP servers on or off on this host. */
    claudeMcpSet: z
      .object({ name: ClaudeMcpEntry.shape.name, on: z.boolean() })
      .strict()
      .optional(),
    /** Read every MCP server's tools again now. */
    refreshMcpTools: z.literal(true).optional(),
  })
  .strict();
export type HostSettingsEvent = z.infer<typeof HostSettingsEvent>;

/** Surface → host: start (or resume) an optional component's download. */
export const HostComponentInstallEvent = z
  .object({
    type: z.literal('host.component_install'),
    ...hostIdField,
    componentId: z.string().min(1),
  })
  .strict();
export type HostComponentInstallEvent = z.infer<typeof HostComponentInstallEvent>;

/**
 * Surface → host: install an agent backend's CLI on this host (Claude Code or
 * Codex). Sent once the user has picked that provider; a host installs nothing
 * for a provider nobody chose.
 */
export const HostBackendInstallEvent = z
  .object({
    type: z.literal('host.backend_install'),
    ...hostIdField,
    backendId: z.string().min(1),
    /** Run the installer even though the CLI is already there (Settings → Reinstall). */
    reinstall: z.boolean().optional(),
  })
  .strict();
export type HostBackendInstallEvent = z.infer<typeof HostBackendInstallEvent>;

/** Surface → host: delete an installed optional component. */
export const HostComponentRemoveEvent = z
  .object({
    type: z.literal('host.component_remove'),
    ...hostIdField,
    componentId: z.string().min(1),
  })
  .strict();
export type HostComponentRemoveEvent = z.infer<typeof HostComponentRemoveEvent>;

/**
 * Host → surfaces: live component-download progress (spec/02 § Optional
 * components). LIVE-ONLY, like `chat.message_delta`: no `seq`, never
 * persisted, never replayed. The SETTLED result lands on `host.host`'s
 * `components[]` instead, which is what a surface that connects mid-download
 * or after one finished reads. Streams to EVERY surface, so a download started
 * on the phone is visible on the desktop.
 */
export const HostComponentProgressEvent = z
  .object({
    type: z.literal('host.component_progress'),
    ...hostIdField,
    componentId: z.string().min(1),
    state: HostComponentState,
    receivedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    error: z.string().min(1).optional(),
    /**
     * What the install is doing right now, for the stretch where bytes alone
     * don't say it. A voice component finishes downloading its weights and then
     * builds a Python runtime for several minutes (spec/02 § Optional
     * components); with only a byte count to render, a surface would sit at
     * 100% looking hung.
     */
    note: z.string().min(1).optional(),
  })
  .strict();
export type HostComponentProgressEvent = z.infer<typeof HostComponentProgressEvent>;

/** Surface → host: apply that host's available host update now. */
export const HostUpdateEvent = z
  .object({
    type: z.literal('host.update'),
    ...hostIdField,
  })
  .strict();
export type HostUpdateEvent = z.infer<typeof HostUpdateEvent>;

/**
 * Server → host: a release has been mirrored; download and verify `version`
 * now and keep it staged (not installed). The host installs it when the server
 * announces it is restarting into that version (spec/11 § Updates in lockstep),
 * so a release costs one drop, not two.
 */
export const HostStageEvent = z
  .object({
    type: z.literal('host.stage'),
    ...hostIdField,
    version: z.string().min(1),
  })
  .strict();
export type HostStageEvent = z.infer<typeof HostStageEvent>;

/**
 * Host → server, just before a planned restart (a self-update, a service
 * restart). The server shows that host's working chats as host restarting until
 * the host reattaches, or host offline once two minutes pass (spec/12 § Chat
 * status).
 */
export const HostRestartingEvent = z
  .object({
    type: z.literal('host.restarting'),
    ...hostIdField,
    /** Why: an `update` reads as updating and, if the host never returns, says so. */
    reason: z.enum(['update', 'restart']),
  })
  .strict();
export type HostRestartingEvent = z.infer<typeof HostRestartingEvent>;

/**
 * Host → server, on the first connection after an update was rolled back: the
 * new build did not come up healthy, so the host went back to `from`.
 */
export const HostUpdateFailedEvent = z
  .object({
    type: z.literal('host.update_failed'),
    ...hostIdField,
    from: z.string().min(1),
    to: z.string().min(1),
    reason: z.string().min(1),
    at: z.string().min(1),
  })
  .strict();
export type HostUpdateFailedEvent = z.infer<typeof HostUpdateFailedEvent>;

/** Surface → host: designate a project root on that host (spec/04 § Folders). */
export const HostFolderAddEvent = z
  .object({
    type: z.literal('host.folder_add'),
    ...hostIdField,
    /** Absolute path on THAT host. Empty is rejected, not ignored. */
    path: z.string().min(1),
  })
  .strict();
export type HostFolderAddEvent = z.infer<typeof HostFolderAddEvent>;

/** Surface → host: change one of Claude Code's MCP servers in that host's Claude config (spec/02). */
export const HostClaudeMcpSaveEvent = z
  .object({
    type: z.literal('host.claude_mcp_save'),
    ...hostIdField,
    name: ClaudeMcpEntry.shape.name,
    origin: ClaudeMcpOrigin,
    server: ClaudeMcpTarget,
  })
  .strict();
export type HostClaudeMcpSaveEvent = z.infer<typeof HostClaudeMcpSaveEvent>;

/** Surface → host: remove one of Claude Code's MCP servers from that host's Claude config. */
export const HostClaudeMcpRemoveEvent = z
  .object({
    type: z.literal('host.claude_mcp_remove'),
    ...hostIdField,
    name: ClaudeMcpEntry.shape.name,
    origin: ClaudeMcpOrigin,
  })
  .strict();
export type HostClaudeMcpRemoveEvent = z.infer<typeof HostClaudeMcpRemoveEvent>;

/** Surface → host: drop a designated project root on that host. */
export const HostFolderRemoveEvent = z
  .object({
    type: z.literal('host.folder_remove'),
    ...hostIdField,
    path: z.string().min(1),
  })
  .strict();
export type HostFolderRemoveEvent = z.infer<typeof HostFolderRemoveEvent>;

/**
 * Surface → host: trust a folder on that host, so its own settings, hooks, skills and instructions load in every
 * chat there (spec/04 § Folder trust). Only a person on an app sends it; an agent cannot.
 */
export const HostTrustedFolderAddEvent = z
  .object({
    type: z.literal('host.trusted_folder_add'),
    ...hostIdField,
    path: z.string().min(1),
  })
  .strict();
export type HostTrustedFolderAddEvent = z.infer<typeof HostTrustedFolderAddEvent>;

/** Surface → host: take a folder off that host's trusted list. */
export const HostTrustedFolderRemoveEvent = z
  .object({
    type: z.literal('host.trusted_folder_remove'),
    ...hostIdField,
    path: z.string().min(1),
  })
  .strict();
export type HostTrustedFolderRemoveEvent = z.infer<typeof HostTrustedFolderRemoveEvent>;

/**
 * Surface → host: read every stored account's usage from Anthropic now,
 * rather than waiting for the ten-minute poll (spec/10 § Surface in Settings —
 * Usage).
 *
 * Exists because the figure a person most wants is the one they are looking at
 * while deciding whether to wait or to add an account, and a reading up to ten
 * minutes old is not that. The host answers with a fresh `host.account`;
 * there is no dedicated reply frame, because the report IS the answer and a
 * second shape would be a second thing to keep in step.
 */
/**
 * Surface → host: read a voice agent provider's models and voices again
 * (Settings → Voice calls → Refresh). Answered by a `host.host` whose
 * `voiceCatalog` carries the new read.
 */
export const HostVoiceCatalogRefreshEvent = z
  .object({
    type: z.literal('host.voice_catalog_refresh'),
    ...hostIdField,
    provider: CatalogProvider,
  })
  .strict();
export type HostVoiceCatalogRefreshEvent = z.infer<typeof HostVoiceCatalogRefreshEvent>;

export const HostBackendUsageRefreshEvent = z
  .object({
    type: z.literal('host.backend_usage_refresh'),
    ...hostIdField,
    backendId: z.string().min(1),
  })
  .strict();
export type HostBackendUsageRefreshEvent = z.infer<typeof HostBackendUsageRefreshEvent>;

/**
 * Surface → host: add a NEW named Claude credential on one host, alongside
 * whatever is already stored, rather than replacing one (spec/10 § Backend
 * credentials — multiple accounts). `token` is required: an added account has
 * to come from somewhere explicit (a pasted `claude setup-token` value) —
 * there is no "re-adopt the host's own login" case here, since that credential
 * is already covered by the first (legacy-seeded or explicitly connected)
 * account. `label` is the user-given name shown in Settings and the per-chat
 * account picker; omitted, the host derives one (e.g. from the resolved
 * account's email, else a numbered placeholder).
 */
export const HostBackendAddAccountEvent = z
  .object({
    type: z.literal('host.backend_add_account'),
    ...hostIdField,
    backendId: z.string().min(1),
    token: z.string().min(1).optional(),
    authMethod: z.enum(['browser', 'device', 'cancel']).optional(),
    requestId: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
  })
  .strict();
export type HostBackendAddAccountEvent = z.infer<typeof HostBackendAddAccountEvent>;

export const SurfaceForegroundedEvent = z
  .object({
    type: z.literal('surface.foregrounded'),
  })
  .strict();
export type SurfaceForegroundedEvent = z.infer<typeof SurfaceForegroundedEvent>;

/**
 * Surface → server: the speech engines this surface can run for a direct call
 * (spec/05 § Speech engines), on connect and whenever that changes. The server
 * keeps the last report per surface, so Settings can show an offline device's.
 */
export const SurfaceSpeechEnginesEvent = z
  .object({
    type: z.literal('surface.speech_engines'),
    stt: SpeechEngineReport.shape.stt,
    tts: SpeechEngineReport.shape.tts,
  })
  .strict();
export type SurfaceSpeechEnginesEvent = z.infer<typeof SurfaceSpeechEnginesEvent>;

export const SurfaceBackgroundedEvent = z
  .object({
    type: z.literal('surface.backgrounded'),
  })
  .strict();
export type SurfaceBackgroundedEvent = z.infer<typeof SurfaceBackgroundedEvent>;

/**
 * Surface → server: how long since the user last touched this computer
 * (spec/09 § Presence heuristic). The desktop app reports the whole host's
 * input idle time, so typing in any app counts; a browser tab can only see
 * input on its own page. Sent every 15s whether or not Patch is on screen —
 * it is how the server tells "at the computer" from "a window left open".
 */
export const SurfaceInputEvent = z
  .object({
    type: z.literal('surface.input'),
    idleMs: z.number().int().nonnegative(),
    /** `system`: any input on the host. `page`: input on this page only. */
    scope: z.enum(['system', 'page']),
    /**
     * Set when the surface knows nobody is at the host: the screen is
     * locked or the host is asleep. Absent otherwise. A server that does
     * not know the field reads `idleMs` alone.
     */
    away: z.enum(['locked', 'asleep']).optional(),
    /**
     * The host running on the same machine as this surface. Sent only by older
     * desktop apps; the server ignores it.
     */
    machineHostId: z.string().min(1).optional(),
  })
  .strict();
export type SurfaceInputEvent = z.infer<typeof SurfaceInputEvent>;

// ---------------------------------------------------------------------------
// Cross-chat tool events
//
// Spec models cross-chat tools as request/response pairs in the audit log.
// `patch.send_to` and `patch.spawn` are fire-and-forget from the source's POV
// but recorded as events for audit (mirrored on the `chat.tool_call` /
// `chat.tool_result` envelope when the tool fires).
//
// `patch.peek.request` and `patch.history.request` are answered by the server
// from its own record of the chat and its own chat status (spec/03 § Cross-chat
// tools), whichever host the chat lives on and whether or not it is online. A
// host never answers one. `requestId` is what the answer is matched by; a frame
// without one (the audit record of a read the host did itself) is not answered.
//
// On `patch.send_to` and `patch.stop`, `requestId` is present ONLY on the wire
// frame for a target on ANOTHER host — that is what tells the server this is a
// relay to perform and answer, rather than an audit record of a call already
// handled locally.

export const PatchPeekRequestEvent = z
  .object({
    type: z.literal('patch.peek.request'),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    /** What the server's answer is matched by; absent on the audit record of a read the host did itself. */
    requestId: z.string().min(1).optional(),
    /** Mirrors `patch_peek`'s own `limit` (default 50, hard cap 200). */
    limit: z.number().int().positive().max(200).optional(),
    ...askingFields,
  })
  .strict();
export type PatchPeekRequestEvent = z.infer<typeof PatchPeekRequestEvent>;

/**
 * The server's answer to `patch_peek` (spec/03 § Cross-chat tools). `result`,
 * present iff `ok`, is the `{ chat_state, events, truncated }` the host's
 * `/internal/peek/:id` returns to the agent, carried opaquely (`unknown`):
 * the host passes it through and the server alone builds it.
 */
export const PatchPeekResponseEvent = z
  .object({
    type: z.literal('patch.peek.response'),
    requestId: z.string().min(1).optional(),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchPeekResponseEvent = z.infer<typeof PatchPeekResponseEvent>;

export const PatchSendToEvent = z
  .object({
    type: z.literal('patch.send_to'),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    message: z.string(),
    /**
     * The id the message is delivered under: the user message it becomes in
     * the target chat carries it, so its reply can be found by it
     * (`patch.reply.request`).
     */
    localId: z.string().min(1),
    /** What `patch.send_to.response` is matched by. */
    requestId: z.string().min(1),
    /** Sent by older hosts, and dropped by the server. */
    voicePrefix: z.string().optional(),
    /**
     * Whether the host should bring the target chat back into the main list.
     * The sending host computes this from its own caller's hidden state before
     * the frame leaves; the owning host has no way to look that caller up.
     */
    revealTarget: z.boolean(),
    /** Armed on the recipient before the message is delivered. */
    goal: z.string().min(1).optional(),
    /** The sender was told the target is archived and still wants to wake it. */
    confirmArchived: z.boolean().optional(),
    /** The sending chat, on the frame the server forwards to the owning host. Set only by the server. */
    source: ChatSource.optional(),
    ...askingFields,
  })
  .strict();
export type PatchSendToEvent = z.infer<typeof PatchSendToEvent>;

/**
 * The owning host's answer to a cross-host `patch_send_to`. NO FALLBACK: a
 * same-host `patch_send_to` resolves synchronously in-process, so before this
 * existed a cross-host one had nothing to carry a `chat_not_found` (or an
 * offline target) back — the calling agent's tool call would hang to its
 * transport timeout instead of failing inside the turn.
 */
export const PatchSendToResponseEvent = z
  .object({
    type: z.literal('patch.send_to.response'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    /** Whether the chat was busy, so the message waits behind its running turn. Stated by the owning host. */
    queued: z.boolean().optional(),
    /** The chat was archived and this message started it again. Stated by the server, which owns the status. */
    targetWasArchived: z.boolean().optional(),
    /** Present when the target's host was offline and the message is held for it until it returns. */
    held: z
      .object({ hostName: z.string().min(1) })
      .strict()
      .optional(),
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchSendToResponseEvent = z.infer<typeof PatchSendToResponseEvent>;

/**
 * Host -> server: the reply to one delivered message (spec/03 § Cross-chat
 * tools). The server answers from its record of `targetChatId`, whichever host
 * owns it: once the turn that took the message `localId` has ended, with what
 * the chat's agent said in it. Answered only then, so a caller may wait as long
 * as the chat takes.
 */
export const PatchReplyRequestEvent = z
  .object({
    type: z.literal('patch.reply.request'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    localId: z.string().min(1),
    ...askingFields,
  })
  .strict();
export type PatchReplyRequestEvent = z.infer<typeof PatchReplyRequestEvent>;

/** The server's answer to `patch.reply.request`: the reply's text, or why the turn failed. */
export const PatchReplyResponseEvent = z
  .object({
    type: z.literal('patch.reply.response'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    result: z.object({ text: z.string() }).strict().optional(),
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchReplyResponseEvent = z.infer<typeof PatchReplyResponseEvent>;

export const PatchSpawnEvent = z
  .object({
    type: z.literal('patch.spawn'),
    sourceChatId: z.string().min(1),
    /**
     * The host the new chat is created on. Required, exactly as on the surface
     * spawn request — an agent spawning a chat is choosing a host whether it
     * realises it or not, so the contract makes it say which.
     */
    ...hostIdField,
    folder: z.string().min(1),
    /** Optional; omitted takes the NAMED host's last-used model (spec/04 § Spawn). */
    model: z.string().min(1).optional(),
    prompt: z.string(),
    /** The stored account the new chat starts on; the named host refuses one it does not hold. */
    preferredAccountId: z.string().min(1).optional(),
    /** Correlates the named host's `patch.spawn.response` with THIS call. */
    requestId: z.string().min(1),
    name: z.string().min(1).optional(),
    permissionMode: PermissionMode.optional(),
    /** Run out of the main list, as a job's chat does. */
    hidden: z.boolean().optional(),
    /** Armed on the new chat before its first turn. */
    goal: z.string().min(1).optional(),
    /** Who the prompt is from, stamped by the server's relay. */
    source: ChatSender.extend({ kind: z.literal('chat') }).optional(),
    /** The tools the asking chat has switched off: the new chat starts with them off (protocol 24). */
    disabledTools: z.array(z.string().min(1)).optional(),
    ...askingFields,
  })
  .strict();
export type PatchSpawnEvent = z.infer<typeof PatchSpawnEvent>;

/**
 * The named host's answer to a cross-host `patch.spawn` (spec/03 § Cross-chat
 * tools: a cross-chat call "resolves rather than buffering ... and the agent
 * decides what to do").
 *
 * NO FALLBACK: without this frame a spawn the target REFUSED (no model
 * catalogue, unknown folder, SDK failure) left the calling agent's tool call
 * reporting success for a chat that does not exist. `ok:false` carries the
 * host's own reason, and `hostId` is required so the error can name the
 * host that refused rather than leaving the agent to guess which of its
 * hosts failed.
 */
export const PatchSpawnResponseEvent = z
  .object({
    type: z.literal('patch.spawn.response'),
    /** Echoed from the request, so a chat with several spawns in flight can tell them apart. */
    requestId: z.string().min(1),
    /** The chat that called `patch_spawn` — the host the answer is relayed back to. */
    sourceChatId: z.string().min(1),
    /** The host that handled the spawn. Required, exactly as on the request. */
    ...hostIdField,
    folder: z.string().min(1),
    ok: z.boolean(),
    /** The new chat, present iff `ok`. */
    chatId: z.string().min(1).optional(),
    /** The target host's own refusal, present iff `!ok`. */
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchSpawnResponseEvent = z.infer<typeof PatchSpawnResponseEvent>;

export const PatchHistoryRequestEvent = z
  .object({
    type: z.literal('patch.history.request'),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    fromSeq: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(200).optional(),
    /** What the server's answer is matched by; absent on the audit record of a read the host did itself. */
    requestId: z.string().min(1).optional(),
    ...askingFields,
  })
  .strict();
export type PatchHistoryRequestEvent = z.infer<typeof PatchHistoryRequestEvent>;

/**
 * The server's answer to `patch_history`. `result`, present iff `ok`, is the
 * `{ events, nextFromSeq }` the host's `/internal/history/:id` returns —
 * carried opaquely for the same reason as `patch.peek.response.result`.
 */
export const PatchHistoryResponseEvent = z
  .object({
    type: z.literal('patch.history.response'),
    requestId: z.string().min(1).optional(),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchHistoryResponseEvent = z.infer<typeof PatchHistoryResponseEvent>;

/**
 * `patch_host_log`: the last lines of a host's daemon log, read by the server
 * through its host-files round trip. The log belongs to a host, so it is named
 * either by the host or by a chat, whose owner the server finds itself.
 */
export const PatchHostLogRequestEvent = z
  .object({
    type: z.literal('patch.host_log.request'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    /** A host's name or `hostId` prefix. Exactly one of `host` and `chatId`. */
    host: z.string().min(1).optional(),
    /** A chat whose owning host's log is wanted. */
    chatId: z.string().min(1).optional(),
    lines: z.number().int().positive().max(2000).optional(),
    ...askingFields,
  })
  .strict();
export type PatchHostLogRequestEvent = z.infer<typeof PatchHostLogRequestEvent>;

export const PatchHostLogResponseEvent = z
  .object({
    type: z.literal('patch.host_log.response'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    ok: z.boolean(),
    /** Present iff `ok`. */
    result: z
      .object({ hostId: z.string().min(1), path: z.string().min(1), lines: z.array(z.string()) })
      .strict()
      .optional(),
    error: z
      .object({
        code: ChatErrorCode,
        message: z.string().min(1),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchHostLogResponseEvent = z.infer<typeof PatchHostLogResponseEvent>;

/** A listing is a page: a request that names no `limit` gets this many chats and no way to ask for more. */
export const LIST_CHATS_DEFAULT_LIMIT = 200;
export const LIST_CHATS_MAX_LIMIT = 500;

export const PatchListChatsRequestEvent = z
  .object({
    type: z.literal('patch.list_chats.request'),
    sourceChatId: z.string().min(1),
    ...listAskingFields,
    /**
     * Which chats to list. Omitted: current chats (not archived, hidden or
     * snoozed). `archived`: only archived ones. `all`: every chat that is not
     * deleted: active, hidden, snoozed and archived (finding a chat by name).
     * `open`: every chat that is not archived or deleted, hidden and snoozed
     * included (the roster a call or the Manager starts with).
     */
    scope: z.enum(['archived', 'all', 'open']).optional(),
    /** Chats per page, up to `LIST_CHATS_MAX_LIMIT`. Omitted: one page of `LIST_CHATS_DEFAULT_LIMIT`, and no `next`. */
    limit: z.number().int().min(1).max(LIST_CHATS_MAX_LIMIT).optional(),
    /** The `next` of the previous page. */
    cursor: z.string().min(1).optional(),
  })
  .strict();
export type PatchListChatsRequestEvent = z.infer<typeof PatchListChatsRequestEvent>;

export const PatchListChatsResponseEvent = z
  .object({
    type: z.literal('patch.list_chats.response'),
    sourceChatId: z.string().min(1),
    requestId: z.string().min(1).optional(),
    /** Present, the list was not looked up and what follows is empty. */
    ...sensitiveAnswerField,
    chatCount: z.number().int().nonnegative(),
    /** Pass as `cursor` for the page after this one. Only sent to a request that gave `limit`; absent on the last page. */
    next: z.string().min(1).optional(),
    /**
     * Every listed chat names the host it lives on. Without this the caller
     * gets a flat list of ids it cannot address: `patch_send_to` and
     * `patch_peek` need to know which host owns a chat before the server can
     * relay to it, and two chats on two hosts can share a folder string.
     */
    chats: z.array(
      z
        .object({
          chatId: z.string().min(1),
          ...hostIdField,
          /**
           * What the server's chat mirror knows about the chat, so a listing is
           * the same whichever host the chat lives on.
           */
          name: z.string().nullable().optional(),
          preview: z.string().nullable().optional(),
          folder: z.string().optional(),
          status: z.enum(['active', 'archived', 'errored', 'deleted']).optional(),
          /**
           * The chat's status as the server decides it (spec/12 § Chat status) —
           * what a listing shows.
           */
          chatStatus: ChatStatusInfo.optional(),
          /** The chat is hidden (spec/04 § Hidden). */
          hidden: z.boolean(),
          /** The chat is snoozed right now (spec/04 § Snooze). */
          snoozed: z.boolean(),
          /** The chat was started by a job (an automation), not by the user. */
          job: z.boolean(),
          pinned: z.boolean().optional(),
          pinnedAt: z.number().nullable().optional(),
          lastUpdated: z.number().optional(),
          statusSummary: z.string().nullable().optional(),
          /** What the chat still has pending: a listing never calls a chat finished that is waiting. */
          inFlight: ChatInFlight.optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type PatchListChatsResponseEvent = z.infer<typeof PatchListChatsResponseEvent>;

export const PatchSearchChatsRequestEvent = z
  .object({
    type: z.literal('patch.search_chats.request'),
    sourceChatId: z.string().min(1),
    ...listAskingFields,
    query: z.string().min(1),
    limit: z.number().int().positive().max(100).optional(),
  })
  .strict();
export type PatchSearchChatsRequestEvent = z.infer<typeof PatchSearchChatsRequestEvent>;

/**
 * How far the server's search index has caught up with the chat record. While
 * it is behind, message matches are partial; name matches are always complete.
 */
export const ChatSearchIndexing = z
  .object({
    chatsDone: z.number().int().nonnegative(),
    chatsTotal: z.number().int().nonnegative(),
  })
  .strict();
export type ChatSearchIndexing = z.infer<typeof ChatSearchIndexing>;

export const PatchSearchChatsResponseEvent = z
  .object({
    type: z.literal('patch.search_chats.response'),
    sourceChatId: z.string().min(1),
    requestId: z.string().min(1).optional(),
    /** Present, the list was not looked up and what follows is empty. */
    ...sensitiveAnswerField,
    query: z.string(),
    /** Chats whose name/folder/summary or whose held messages matched, best first. */
    results: z.array(
      z
        .object({
          chatId: z.string().min(1),
          ...hostIdField,
          name: z.string().nullable(),
          folder: z.string(),
          status: z.enum(['active', 'archived', 'errored', 'deleted']),
          hidden: z.boolean(),
          snoozed: z.boolean(),
          lastUpdated: z.number(),
          /** Which part of the chat matched. */
          matchedIn: z.array(z.enum(['name', 'folder', 'summary', 'messages'])),
          /** Up to three message excerpts around the match. */
          excerpts: z.array(
            z.object({ seq: z.number().int(), role: z.string(), text: z.string() }).strict(),
          ),
        })
        .strict(),
    ),
    truncated: z.boolean(),
    /** Chats the server holds no message log for, so only their metadata was searched. */
    chatsWithoutLog: z.number().int().nonnegative(),
    /** Present while the search index is still catching up: message matches are partial. */
    indexing: ChatSearchIndexing.optional(),
  })
  .strict();
export type PatchSearchChatsResponseEvent = z.infer<typeof PatchSearchChatsResponseEvent>;

export const PatchActivityRequestEvent = z
  .object({
    type: z.literal('patch.activity.request'),
    sourceChatId: z.string().min(1),
    ...listAskingFields,
    since: z.number().int().nonnegative(),
    until: z.number().int().nonnegative(),
    /** Resume cursor from a prior truncated response (spec/06). */
    messagesCursor: z.number().int().nonnegative().optional(),
    /**
     * Ask for the chat dwell sessions too. The response carries `chatSessions`
     * only when this is set.
     */
    includeSessions: z.boolean().optional(),
    /** Resume cursor for `chatSessions`, independent of `messagesCursor`. */
    sessionsCursor: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
  })
  .strict();
export type PatchActivityRequestEvent = z.infer<typeof PatchActivityRequestEvent>;

/**
 * What produced an `ActivityMessage` (spec/06 § `patch_activity`), read
 * straight off the persisted turn's own `jobTrigger`/`hookTrigger`/
 * `goalTrigger`/`origin` flags (`ChatMessageEvent` above). Absent means
 * `'user'` — a person actually typing it (composer, voice, a fork/side
 * message) — which is also why `'user'` is never sent explicitly, the same
 * convention as those flags themselves. `'job'`/`'hook'`/`'goal'` are a job's
 * fire into an existing chat, an agent-response hook's block resubmit, and a
 * goal evaluator's not-met resubmit respectively; `'machine'` is everything
 * else the host started on its own — a self-wake firing, a finished-chats
 * delivery to the Manager, a `patch_delegate` subagent's relay to its parent, the todo
 * list advancing.
 */
export const ActivityMessageKind = z.enum(['job', 'hook', 'goal', 'machine']);
export type ActivityMessageKind = z.infer<typeof ActivityMessageKind>;

export const ActivityMessage = z
  .object({
    chatId: z.string().min(1),
    chatName: z.string().nullable(),
    ...hostIdField,
    folder: z.string(),
    text: z.string(),
    ts: z.number().int().nonnegative(),
    /** See {@link ActivityMessageKind}. Absent means a person typed this. */
    kind: ActivityMessageKind.optional(),
  })
  .strict();
export type ActivityMessage = z.infer<typeof ActivityMessage>;

/** A period a chat sat open on a surface that was both focused and visible (spec/05). */
export const ActivityChatSession = z
  .object({
    chatId: z.string().min(1),
    chatName: z.string().nullable(),
    ...hostIdField,
    folder: z.string(),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();
export type ActivityChatSession = z.infer<typeof ActivityChatSession>;

/**
 * The server's answer to `patch_activity` (spec/06 § Cross-chat toolset) — the
 * user's OWN messages across every host, read through the chats' own logs, and
 * (when the request set `includeSessions`) the chat dwell sessions the server
 * recorded from every surface's focus/visibility frames.
 * Paged: a truncated list carries its own resume cursor, used as
 * `messagesCursor` / `sessionsCursor` on the next request.
 */
export const PatchActivityResponseEvent = z
  .object({
    type: z.literal('patch.activity.response'),
    sourceChatId: z.string().min(1),
    requestId: z.string().min(1).optional(),
    /** Present, the list was not looked up and what follows is empty. */
    ...sensitiveAnswerField,
    messages: z.array(ActivityMessage),
    messagesTruncated: z.boolean(),
    nextMessagesCursor: z.number().int().nonnegative().optional(),
    /** Present only when the request set `includeSessions`. */
    chatSessions: z.array(ActivityChatSession).optional(),
    sessionsTruncated: z.boolean().optional(),
    nextSessionsCursor: z.number().int().nonnegative().optional(),
  })
  .strict();
export type PatchActivityResponseEvent = z.infer<typeof PatchActivityResponseEvent>;

/**
 * Settings → Computer use (spec/06 § Browser tools). Server → host: report
 * whether this host's agent browser is driving it, or stop it.
 */
export const PatchBrowserUseRequestEvent = z
  .object({
    type: z.literal('patch.browser_use.request'),
    requestId: z.string().min(1),
    action: z.enum(['status', 'stop']),
  })
  .strict();
export type PatchBrowserUseRequestEvent = z.infer<typeof PatchBrowserUseRequestEvent>;

/**
 * Changes Screen control on a host (spec/02 § Screen control): `set-mode` sets its mode,
 * `open-permission` opens the system pane for the permission it is missing. Answered with
 * `patch.browser_use.response`. Sent only to a host whose last status carried `screen`.
 */
export const PatchScreenControlRequestEvent = z
  .object({
    type: z.literal('patch.screen_control.request'),
    requestId: z.string().min(1),
    action: z.enum(['set-mode', 'open-permission']),
    /** With `set-mode`. */
    mode: ScreenMode.optional(),
  })
  .strict();
export type PatchScreenControlRequestEvent = z.infer<typeof PatchScreenControlRequestEvent>;

/** Surface → host: who has the computer this chat is using (spec/02 § Screen control). Ignored when the chat has no screen session. */
export const PatchScreenControlDriveEvent = z
  .object({
    type: z.literal('patch.screen_control.drive'),
    chatId: z.string().min(1),
    action: z.enum(['take-over', 'hand-back', 'stop']),
  })
  .strict();
export type PatchScreenControlDriveEvent = z.infer<typeof PatchScreenControlDriveEvent>;

export const PatchBrowserUseResponseEvent = z
  .object({
    type: z.literal('patch.browser_use.response'),
    requestId: z.string().min(1),
    /** True while an action that moves the pointer or types is running. */
    active: z.boolean(),
    /** Plain-language label of the running action, when active. */
    actionLabel: z.string().min(1).optional(),
    /** When the current run of activity began (ms epoch), when active. */
    since: z.number().int().nonnegative().optional(),
    /** Browser windows currently open. */
    tabs: z.number().int().nonnegative(),
    /** When the user last pressed Stop (ms epoch). */
    lastStoppedAt: z.number().int().nonnegative().optional(),
    /** Present on a `stop` answer: how many windows it closed. */
    closed: z.number().int().nonnegative().optional(),
    /** Screen control on this host; absent where the host cannot offer it. */
    screen: ScreenUseStatus.optional(),
    /** What the host could not do: a screen status it could not check, or a `patch.screen_control.request` it could not carry out. */
    error: z.string().min(1).optional(),
  })
  .strict();
export type PatchBrowserUseResponseEvent = z.infer<typeof PatchBrowserUseResponseEvent>;

export const PatchStopEvent = z
  .object({
    type: z.literal('patch.stop'),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    /** What `patch.stop.response` is matched by. */
    requestId: z.string().min(1),
    ...askingFields,
  })
  .strict();
export type PatchStopEvent = z.infer<typeof PatchStopEvent>;

/** The owning host's answer to a cross-host `patch_stop`. */
export const PatchStopResponseEvent = z
  .object({
    type: z.literal('patch.stop.response'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    error: z
      .object({ code: ChatErrorCode, message: z.string().min(1) })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchStopResponseEvent = z.infer<typeof PatchStopResponseEvent>;

export const PatchSnoozeEvent = z
  .object({
    type: z.literal('patch.snooze'),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    /** When the target's snooze ends (ms epoch), or null to unsnooze it. */
    snoozedUntil: z.number().int().positive().nullable(),
    /** What `patch.snooze.response` is matched by. */
    requestId: z.string().min(1),
    ...askingFields,
  })
  .strict();
export type PatchSnoozeEvent = z.infer<typeof PatchSnoozeEvent>;

/** The owning host's answer to a `patch_snooze`. */
export const PatchSnoozeResponseEvent = z
  .object({
    type: z.literal('patch.snooze.response'),
    requestId: z.string().min(1),
    sourceChatId: z.string().min(1),
    targetChatId: z.string().min(1),
    ok: z.boolean(),
    error: z
      .object({ code: ChatErrorCode, message: z.string().min(1) })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchSnoozeResponseEvent = z.infer<typeof PatchSnoozeResponseEvent>;

export const PatchJobCreateEvent = z
  .object({
    type: z.literal('patch.job_create'),
    sourceChatId: z.string().min(1),
    jobId: z.string().min(1),
    name: z.string().optional(),
  })
  .strict();
export type PatchJobCreateEvent = z.infer<typeof PatchJobCreateEvent>;

export const PatchJobUpdateEvent = z
  .object({
    type: z.literal('patch.job_update'),
    sourceChatId: z.string().min(1),
    jobId: z.string().min(1),
  })
  .strict();
export type PatchJobUpdateEvent = z.infer<typeof PatchJobUpdateEvent>;

export const PatchJobDeleteEvent = z
  .object({
    type: z.literal('patch.job_delete'),
    sourceChatId: z.string().min(1),
    jobId: z.string().min(1),
  })
  .strict();
export type PatchJobDeleteEvent = z.infer<typeof PatchJobDeleteEvent>;

export const PatchJobToggleEvent = z
  .object({
    type: z.literal('patch.job_toggle'),
    sourceChatId: z.string().min(1),
    jobId: z.string().min(1),
    enabled: z.boolean(),
  })
  .strict();
export type PatchJobToggleEvent = z.infer<typeof PatchJobToggleEvent>;

// ---------------------------------------------------------------------------
// Jobs RPC bridge (group 10 BLOCKER B.8 + B.9).
//
// The host runs `patch jobs …` commands that hit the host's
// UDS. The host then needs to relay the mutation upstream to the SERVER
// (which is the canonical owner of `/data/jobs/*.json`). The transport is
// the existing host-link WebSocket; the protocol is a request/response
// pair carried by these two events.
//
// `payload` and `result` are open-ended JSON; the receiving side validates
// against the canonical zod schema in `@patch/wire/jobs`.
//
// NO FALLBACK: if the link is offline when a request is issued, the host
// surfaces an MCP-level error rather than buffering to memory.

export const PatchJobsOp = z.enum([
  'list',
  'get',
  'create',
  'patch',
  'delete',
  'enable',
  'disable',
  'runs',
  'webhooks',
]);
export type PatchJobsOp = z.infer<typeof PatchJobsOp>;

export const PatchJobsRequestEvent = z
  .object({
    type: z.literal('patch.jobs.request'),
    requestId: z.string().min(1),
    op: PatchJobsOp,
    /** For get/patch/delete/enable/disable/runs/webhooks: the target jobId. */
    jobId: z.string().min(1).optional(),
    /** For create/patch: the body. */
    body: z.unknown().optional(),
    /** For runs/webhooks: optional limit (1..200). */
    limit: z.number().int().positive().max(200).optional(),
  })
  .strict();
export type PatchJobsRequestEvent = z.infer<typeof PatchJobsRequestEvent>;

/**
 * Ask the server to run something now: a job's action (`run`), or a check on its own (`testGate`).
 * An event of its own because `patch.jobs.request` has a closed list of ops, which an older server
 * would refuse to see grow. Answered by `patch.jobs.response`.
 */
export const PatchJobsRunRequestEvent = z
  .object({
    type: z.literal('patch.jobs.run.request'),
    requestId: z.string().min(1),
    op: openEnum(['run', 'testGate']),
    /** For run: the target jobId. */
    jobId: z.string().min(1).optional(),
    /** For testGate: `{ gate }`. */
    body: z.unknown().optional(),
  })
  .strict();
export type PatchJobsRunRequestEvent = z.infer<typeof PatchJobsRunRequestEvent>;

export const PatchJobsResponseEvent = z
  .object({
    type: z.literal('patch.jobs.response'),
    requestId: z.string().min(1),
    /** When `ok`, `result` carries the operation's return value (Job, Job[], or null). */
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: openEnum(['not_found', 'invalid_input', 'internal', 'offline']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchJobsResponseEvent = z.infer<typeof PatchJobsResponseEvent>;

// ---------------------------------------------------------------------------
// Webhooks RPC bridge (spec/08 § Webhook tools).
//
// A chat's webhook tools reach the host, and the host asks the server, which
// owns addresses, groups and the request log, and decides what a person must
// allow (spec/10 § Callers). `chatId` is the calling chat. `body` is the
// tool's arguments with webhooks and groups named as the chat named them.

export const PatchWebhooksOp = z.enum([
  'list',
  'get',
  'create',
  'update',
  'rotate',
  'end_previous_secret',
  'delete',
  'groups',
  'group_create',
  'group_rename',
  'group_delete',
  'group_add',
  'group_remove',
  'requests',
  'request',
  'subscribe',
  'subscription_update',
  'subscriptions',
  'unsubscribe',
]);
export type PatchWebhooksOp = z.infer<typeof PatchWebhooksOp>;

export const PatchWebhooksRequestEvent = z
  .object({
    type: z.literal('patch.webhooks.request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    op: PatchWebhooksOp,
    body: z.unknown().optional(),
    ...askingFields,
  })
  .strict();
export type PatchWebhooksRequestEvent = z.infer<typeof PatchWebhooksRequestEvent>;

export const PatchWebhooksResponseEvent = z
  .object({
    type: z.literal('patch.webhooks.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: openEnum(['not_found', 'invalid_input', 'forbidden', 'conflict', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchWebhooksResponseEvent = z.infer<typeof PatchWebhooksResponseEvent>;

// ---------------------------------------------------------------------------
// Background task resource RPC (server → host → the host's process table).
//
// `patch.background_task_stats.request` is server-originated and backs the
// surface's background task bar: it names the background ids the surface can
// see still running and asks the host what each is costing the host
// (spec/02 § Background task completions). Routed to the chat's own host by
// `chatId`, because the processes only exist there.
//
// NO FALLBACK, and it is the whole shape of this pair: the response carries a
// stat ONLY for a task the host actually measured. An id that came back with
// no entry was not measured — a backgrounded sub-agent has no process of its
// own, and a command whose processes have exited has none left — and the
// surface must render nothing for it rather than a zero, which is a reading.

export const BackgroundTaskStat = z
  .object({
    /** The background id the launch reported, as the request named it. */
    taskId: z.string().min(1),
    /**
     * Summed over the task's process tree: each process's share of ONE core
     * averaged across its own lifetime, so a four-core build legitimately
     * exceeds 100.
     */
    cpuPercent: z.number().nonnegative(),
    /** Summed resident set size, in bytes. Current, not averaged. */
    rssBytes: z.number().int().nonnegative(),
    /** How many processes the figures were summed over. Always at least one. */
    processes: z.number().int().positive(),
  })
  .strict();
export type BackgroundTaskStat = z.infer<typeof BackgroundTaskStat>;

export const PatchBackgroundTaskStatsRequestEvent = z
  .object({
    type: z.literal('patch.background_task_stats.request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    /** The background ids to measure. Capped: this runs on a poll. */
    taskIds: z.array(z.string().min(1)).min(1).max(50),
  })
  .strict();
export type PatchBackgroundTaskStatsRequestEvent = z.infer<
  typeof PatchBackgroundTaskStatsRequestEvent
>;

export const PatchBackgroundTaskStatsResponseEvent = z
  .object({
    type: z.literal('patch.background_task_stats.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /**
     * One entry per MEASURED task, in no particular order, and never one per
     * requested id. A requested id missing from this array is the host
     * saying it could not measure that task.
     */
    stats: z.array(BackgroundTaskStat).optional(),
    error: z
      .object({
        /**
         * - `chat_not_found` — no chat with that id on this host (→ 404).
         * - `no_process_table` — the host has no usable `lsof`/`ps`, so NO task
         *   can be measured here. Distinct from an empty `stats`, which means
         *   the tools ran and found nothing (→ 501).
         * - `internal` — unexpected host-side failure (→ 502).
         */
        code: z.enum(['chat_not_found', 'no_process_table', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchBackgroundTaskStatsResponseEvent = z.infer<
  typeof PatchBackgroundTaskStatsResponseEvent
>;

export const PatchDelegateControlRequestEvent = z
  .object({
    type: z.literal('patch.delegate_control.request'),
    requestId: z.string().min(1),
    /** The parent chat; the host refuses a delegate that is not this chat's own. */
    chatId: z.string().min(1),
    delegateId: z.string().min(1),
    action: z.enum(['pause', 'resume', 'spin_off']),
  })
  .strict();
export type PatchDelegateControlRequestEvent = z.infer<typeof PatchDelegateControlRequestEvent>;

export const PatchDelegateControlResponseEvent = z
  .object({
    type: z.literal('patch.delegate_control.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** False when the delegate had already finished — idempotent, like `patch_delegate_stop`. */
    applied: z.boolean().optional(),
    /** `spin_off` only: the id of the new ordinary chat. */
    spunOffChatId: z.string().min(1).optional(),
    error: z
      .object({
        code: z.enum(['chat_not_found', 'not_a_delegate', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchDelegateControlResponseEvent = z.infer<typeof PatchDelegateControlResponseEvent>;

// Change a running task's check-in interval (the bar's "next check-in" control).
export const PatchWatchCheckInRequestEvent = z
  .object({
    type: z.literal('patch.watch_checkin.request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    taskId: z.string().min(1),
    checkInSec: z.number().int().positive(),
  })
  .strict();
export type PatchWatchCheckInRequestEvent = z.infer<typeof PatchWatchCheckInRequestEvent>;

export const PatchWatchCheckInResponseEvent = z
  .object({
    type: z.literal('patch.watch_checkin.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** False when the task is not running (already ended or unknown). */
    updated: z.boolean().optional(),
    error: z
      .object({
        code: z.enum(['chat_not_found', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchWatchCheckInResponseEvent = z.infer<typeof PatchWatchCheckInResponseEvent>;

// Read the tail of a task's combined stdout+stderr (the bar's log view).
export const PatchWatchOutputRequestEvent = z
  .object({
    type: z.literal('patch.watch_output.request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    taskId: z.string().min(1),
    /** Last N lines wanted. */
    tail: z.number().int().positive(),
  })
  .strict();
export type PatchWatchOutputRequestEvent = z.infer<typeof PatchWatchOutputRequestEvent>;

export const PatchWatchOutputResponseEvent = z
  .object({
    type: z.literal('patch.watch_output.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    output: z.string().optional(),
    error: z
      .object({
        code: z.enum(['chat_not_found', 'task_not_found', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchWatchOutputResponseEvent = z.infer<typeof PatchWatchOutputResponseEvent>;

/** Server -> host: ownership reconciliation is complete; startup work may resume. */
export const HostReconciledEvent = z
  .object({ type: z.literal('host.reconciled'), ...hostIdField })
  .strict();
export type HostReconciledEvent = z.infer<typeof HostReconciledEvent>;

/**
 * Host -> server: a turn began in a chat (spec/01 § Chat record, spec/03 § Host
 * outbox). A fact for the record and for the chat's status, not a transcript
 * row: the server keeps it beside the chat's entries and does not relay it to
 * surfaces. `seq` is the chat's highest seq when the turn began (-1 before its
 * first entry), which places the boundary between entries without taking a seq
 * of its own; the turn is identified by `turnId`. Sent through the outbox.
 */
export const ChatTurnStartedEvent = z
  .object({
    type: z.literal('chat.turn_started'),
    chatId: z.string().min(1),
    turnId: z.string().min(1),
    seq: z.number().int().min(-1),
    at: z.number().int().nonnegative(),
    branchId: z.string().min(1).optional(),
    harness: HarnessId.optional(),
    /** Null when the chat names no model (the provider's own default ran). */
    model: z.string().min(1).nullable().optional(),
    origin: TurnOrigin.optional(),
    /** The provider's own session the turn ran in. */
    sessionId: z.string().min(1).optional(),
    ...nativeRefField,
    ...branchableField,
  })
  .strict();
export type ChatTurnStartedEvent = z.infer<typeof ChatTurnStartedEvent>;

/**
 * Host -> server: a turn ended, with its outcome (spec/01 § Chat record). Placed
 * and identified as `chat.turn_started` is; `seq` is the chat's highest seq
 * when the turn ended. `error` is the code and the provider's own wording when
 * it failed.
 */

export const ChatTurnEndedEvent = z
  .object({
    type: z.literal('chat.turn_ended'),
    chatId: z.string().min(1),
    turnId: z.string().min(1),
    seq: z.number().int().min(-1),
    at: z.number().int().nonnegative(),
    outcome: TurnOutcome,
    /** On a `stopped` outcome: who ended it (a newer message counts as `other`). */
    stoppedBy: StoppedBy.optional(),
    error: z
      .object({ code: ChatErrorCode, message: z.string(), provider: ProviderError.optional() })
      .strict()
      .optional(),
    branchId: z.string().min(1).optional(),
  })
  .strict();
export type ChatTurnEndedEvent = z.infer<typeof ChatTurnEndedEvent>;

/**
 * Host -> server: the history of one chat that a server's record did not keep
 * before it kept everything (artifacts, tool-run summaries, answered
 * questions), sent once per chat (spec/01 § Chat record). Taken into the record
 * without being broadcast; `done` closes the chat and is acknowledged with
 * `host.record_import_ack`.
 */
export const HostRecordImportEvent = z
  .object({
    type: z.literal('host.record_import'),
    chatId: z.string().min(1),
    /** Typed shallowly; the server validates each as a frame of its own. */
    events: z.array(z.object({ type: z.string().min(1) }).passthrough()),
    done: z.boolean(),
  })
  .strict();
export type HostRecordImportEvent = z.infer<typeof HostRecordImportEvent>;

/** Server -> host: the record holds what `host.record_import` sent for this chat. */
export const HostRecordImportAckEvent = z
  .object({ type: z.literal('host.record_import_ack'), chatId: z.string().min(1) })
  .strict();
export type HostRecordImportAckEvent = z.infer<typeof HostRecordImportAckEvent>;

/**
 * Host -> server: one transcript event from the host's outbox (spec/01 § Host
 * outbox). `position` numbers the host's outbox across every chat; the server
 * commits `event` durably, then acknowledges the position with
 * `host.outbox_ack`. A host resends everything after the last acknowledged
 * position whenever it reconnects. The only way a transcript event reaches the
 * server: one sent bare is refused.
 */
export const HostOutboxEvent = z
  .object({
    type: z.literal('host.outbox'),
    position: z.number().int().nonnegative(),
    /** Typed shallowly; the server validates it as a frame of its own. */
    event: z.object({ type: z.string().min(1) }).passthrough(),
  })
  .strict();
export type HostOutboxEvent = z.infer<typeof HostOutboxEvent>;

/** Server -> host: every outbox position up to `through` is committed (spec/01 § Host outbox). */
export const HostOutboxAckEvent = z
  .object({
    type: z.literal('host.outbox_ack'),
    through: z.number().int().nonnegative(),
  })
  .strict();
export type HostOutboxAckEvent = z.infer<typeof HostOutboxAckEvent>;

/**
 * Server -> host: one message from the host's inbox (spec/01 § Host inbox). The
 * server writes it to disk and numbers it per host before it tells anyone it was
 * accepted, and resends it until the host acknowledges the position. The host
 * applies each position once. `epoch` names the inbox file, so a host that
 * remembers a position from an inbox since replaced starts again.
 */
export const HostInboxEvent = z
  .object({
    type: z.literal('host.inbox'),
    epoch: z.string().min(1),
    position: z.number().int().nonnegative(),
    /** Typed shallowly; the host validates it as a frame of its own. */
    event: z.object({ type: z.string().min(1) }).passthrough(),
  })
  .strict();
export type HostInboxEvent = z.infer<typeof HostInboxEvent>;

/** Host -> server: every inbox position up to `through` is applied and kept (spec/01 § Host inbox). */
export const HostInboxAckEvent = z
  .object({
    type: z.literal('host.inbox_ack'),
    epoch: z.string().min(1),
    through: z.number().int().nonnegative(),
  })
  .strict();
export type HostInboxAckEvent = z.infer<typeof HostInboxAckEvent>;

/**
 * Server -> host, through the host inbox: where a chat that keeps its id lives now (the Manager,
 * spec/04 § Moving to another host). Sent to the host it left and to the host it went to. `toHostId`
 * equal to the receiver's own id means the chat is now its own: it creates the chat, numbers
 * its entries from `nextSeq` (the server's high-water mark + 1, the one thing the server says
 * about numbering) and announces it. Any other receiver stops everything running for the chat,
 * ends its session and forgets it. `folder` is where it runs on the new host; absent is that
 * host's default. `track` is the chat's branch list and active branch as the server holds them, so the
 * new host continues on the same branch; absent for a chat the server holds no row for (it starts on
 * its main branch). `disabledTools` is the chat's switched-off tools as the server holds them, which
 * replace any the new host kept from before; absent: unchanged (protocol 25). Sessions are per host
 * and not carried.
 */
export const ChatMovedEvent = z
  .object({
    type: z.literal('chat.moved'),
    chatId: z.string().min(1),
    toHostId: HostId,
    nextSeq: z.number().int().nonnegative(),
    folder: z.string().min(1).optional(),
    track: z
      .object({ branches: z.array(ChatBranch).min(1), activeBranchId: z.string().min(1) })
      .strict()
      .optional(),
    disabledTools: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type ChatMovedEvent = z.infer<typeof ChatMovedEvent>;

/**
 * Server → host: whether the server's queue holds work for the chats named (a
 * message waiting, or one in flight to the host). Sent when that changes and in
 * reply to each `host.queue_input`. With `complete`, `chats` is every chat the
 * server holds work for and any other chat of the host is held for nothing:
 * sent on attach, so a hold the server no longer has does not survive it. Not an
 * inbox event: it states the present, so a later frame replaces an earlier one.
 * A snooze until done waits while a chat is held.
 */
export const ChatQueueHeldEvent = z
  .object({
    type: z.literal('chat.queue_held'),
    chats: z.array(z.object({ chatId: z.string().min(1), held: z.boolean() }).strict()),
    complete: z.boolean().optional(),
  })
  .strict();
export type ChatQueueHeldEvent = z.infer<typeof ChatQueueHeldEvent>;

// `patch.skills.request` is server-originated: it backs
// `GET /api/skills?folder=&hostId=` (the job-editor's Skill picker, the
// chat transcript's Skill tool-call link, and the composer's `/`
// autocomplete). The host owns the project filesystem, so the server
// round-trips this RPC and the host lists the skills available in
// `<folder>/.claude/skills` (each subdir that contains a `SKILL.md`).

export const PatchSkillsRequestEvent = z
  .object({
    type: z.literal('patch.skills.request'),
    requestId: z.string().min(1),
    /** Absolute host-side folder whose `.claude/skills` is listed. */
    folder: z.string().min(1),
    /**
     * The host whose filesystem is being asked. Skills are PER HOST — a
     * folder's `.claude/skills` only exists on the host that has it
     * checked out, and a host-level skill (e.g. one that lives in
     * `~/.claude/skills` only where a particular tool is installed) only
     * exists on that one host. Required so the request is routed to the
     * caller's actual folder/host rather than falling back to "whichever
     * host last attached" (NO FALLBACK — see `hostIdField` above).
     */
    ...hostIdField,
  })
  .strict();
export type PatchSkillsRequestEvent = z.infer<typeof PatchSkillsRequestEvent>;

export const PatchSkillsResponseEvent = z
  .object({
    type: z.literal('patch.skills.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** Skill names (the `.claude/skills/<name>` dirs), sorted. With `paths`, `descriptions` and `frontmatter`, present whenever `ok`. */
    skills: z.array(z.string()).optional(),
    /**
     * The absolute host-side file defining each skill, keyed by skill name —
     * the `SKILL.md` of a directory-shaped skill, or the flat `<name>.md`. This
     * is what lets a surface link straight to a skill's source (spec/14 § Jobs
     * view) rather than guess which of the two layouts, in which of the two
     * directories, a given name came from.
     */
    paths: z.record(z.string()).optional(),
    /**
     * Each skill's frontmatter `description:`, keyed by skill name — parsed the
     * same lenient way `ClaudeMemoryEntry` reads a memory file's frontmatter
     * (`listClaudeMemories`). A surface with no description shows a link
     * with no tooltip rather than inventing one. A skill whose frontmatter has
     * no `description:` (or none at all) is simply absent from this map, not
     * present with an empty string.
     */
    descriptions: z.record(z.string()).optional(),
    /**
     * Each skill's WHOLE parsed frontmatter block, keyed by skill name then by
     * frontmatter key (`description`, `user-invocable`, `argument-hint`, any
     * other key the file declares) — every value a raw string, exactly as
     * written after the `key:`. Supersedes `descriptions` as the composer's source for a
     * skill's preview panel (spec/14 § Skill autocomplete), which shows the
     * rest of the frontmatter beyond the description. A skill with no
     * frontmatter block at all is absent from this map, not present with `{}`.
     */
    frontmatter: z.record(z.record(z.string())).optional(),
    error: z
      .object({
        code: z.enum(['folder_not_found', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchSkillsResponseEvent = z.infer<typeof PatchSkillsResponseEvent>;

// `patch.models.request` is server-originated: it backs `GET /api/models` (the
// new-chat model picker). The host holds the Claude Code OAuth credential, so
// only the host can read Anthropic's model list — it does, on a TTL, and
// answers with the catalogue (spec/02 § Model catalogue). NO FALLBACK: a
// credential/API failure comes back as `ok:false`, never a stale invented list.

export const PatchModelsRequestEvent = z
  .object({
    type: z.literal('patch.models.request'),
    requestId: z.string().min(1),
    /**
     * The host whose catalogue is being asked for. The catalogue is PER HOST —
     * a chat's host is chosen before its model, and the models offered are that
     * host's, across that host's backends (spec/02 § Model catalogue).
     */
    ...hostIdField,
    /** Stamped by the hub — the surface the response routes back to. */
    ...forSurfaceIdField,
  })
  .strict();
export type PatchModelsRequestEvent = z.infer<typeof PatchModelsRequestEvent>;

/** One backend's failure to answer, alongside the backends that did. */
export const ModelCatalogueError = z
  .object({
    backend: z.string().min(1),
    code: z.enum(['oauth_unavailable', 'upstream', 'internal']),
    message: z.string(),
  })
  .strict();
export type ModelCatalogueError = z.infer<typeof ModelCatalogueError>;

/**
 * One host's model catalogue across its backends (spec/02 § Model catalogue).
 *
 * `models` and `errors` are BOTH populated in the normal partial-failure case:
 * a host with two backends where one credential expired still offers the
 * other's models, and the picker shows the error against the failing backend
 * while the models that resolved stay selectable. That is why there is no
 * single `ok` flag any more — it could only have described the whole host, and
 * the whole host is no longer the unit that succeeds or fails.
 */
export const PatchModelsResponseEvent = z
  .object({
    type: z.literal('patch.models.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    /**
     * Selectable models, newest-first. `id` is the SDK `--model` value;
     * `backend` names which of the host's backends serves it, and is what a
     * chosen model uses to select the backend the chat runs on.
     */
    models: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          backend: z.string().min(1),
        })
        .strict(),
    ),
    /** Empty when every backend answered. */
    errors: z.array(ModelCatalogueError),
    /** When the catalogue was last read from the providers (ISO 8601). */
    fetchedAt: z.string().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type PatchModelsResponseEvent = z.infer<typeof PatchModelsResponseEvent>;

// `patch.backends.request` is server-originated: it backs `GET /api/hosts/backends`
// (the CLI's `hosts backends --host`). The backend list and the machine's view
// of the shared accounts are the host's own, so only that host can answer.
export const PatchBackendsRequestEvent = z
  .object({
    type: z.literal('patch.backends.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** Stamped by the hub — the surface the response routes back to. */
    ...forSurfaceIdField,
  })
  .strict();
export type PatchBackendsRequestEvent = z.infer<typeof PatchBackendsRequestEvent>;

/** Opaque to the wire: the host's own `backends.list()` / `backends.accounts()` rows. */
export const PatchBackendsResponseEvent = z
  .object({
    type: z.literal('patch.backends.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    backends: z.array(z.record(z.unknown())),
    accounts: z.array(z.record(z.unknown())),
    ...forSurfaceIdField,
  })
  .strict();
export type PatchBackendsResponseEvent = z.infer<typeof PatchBackendsResponseEvent>;

// `patch.recurrence.translate.request` is server-originated: it backs
// `POST /api/jobs/recurrence/translate` (spec/08 § Recurrence — the job
// editor's natural-language schedule input). The host holds the Claude
// Code OAuth credential, so only it can run the one-shot translation call —
// same reason `patch.models.request` exists. NO FALLBACK: a translation the
// host can't confidently produce, or one the server can't validate/describe
// once it comes back, is `ok:false` with a reason, never a guessed RRULE.

export const PatchRecurrenceTranslateRequestEvent = z
  .object({
    type: z.literal('patch.recurrence.translate.request'),
    requestId: z.string().min(1),
    /** Free text the user typed, e.g. "every 3rd Sunday between May and August". */
    phrase: z.string().min(1),
    /**
     * Which host runs the one-shot query — the host that holds the OAuth
     * credential and the account-failover credit gate, exactly as
     * `patch.models.request` names a host for its catalogue read.
     */
    ...hostIdField,
    /** Stamped by the hub — the surface the response routes back to. */
    ...forSurfaceIdField,
  })
  .strict();
export type PatchRecurrenceTranslateRequestEvent = z.infer<
  typeof PatchRecurrenceTranslateRequestEvent
>;

export const PatchRecurrenceTranslateResponseEvent = z
  .object({
    type: z.literal('patch.recurrence.translate.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    /**
     * The bare RRULE value string the model produced, present only when
     * `ok:true`. The SERVER still validates this (`RRule.fromString`) and
     * confirms it renders through `describeRecurrence` before ever handing
     * it back to the client — this field carries the model's raw claim, not
     * a value already known to be trustworthy.
     */
    rrule: z.string().min(1).optional(),
    ok: z.boolean(),
    /** Present when `ok:false` — why the host couldn't produce a rule. */
    error: z.string().optional(),
    ...forSurfaceIdField,
  })
  .strict();
export type PatchRecurrenceTranslateResponseEvent = z.infer<
  typeof PatchRecurrenceTranslateResponseEvent
>;

// `patch.goal_draft.request` is server-originated: it backs
// `POST /api/chats/:id/goal-draft`, the goal that "Until done" offers a
// chat that has none (spec/04 § Snooze). The host writes the goal from the chat's
// own conversation and only returns it; nothing is set until the user accepts or
// edits it. NO FALLBACK: a draft that could not be written is `ok:false` with a
// reason, never an empty or invented goal.

export const PatchGoalDraftRequestEvent = z
  .object({
    type: z.literal('patch.goal_draft.request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
  })
  .strict();
export type PatchGoalDraftRequestEvent = z.infer<typeof PatchGoalDraftRequestEvent>;

export const PatchGoalDraftResponseEvent = z
  .object({
    type: z.literal('patch.goal_draft.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    goal: z.string().min(1).optional(),
    /** Present when `ok:false`. */
    error: z.string().optional(),
  })
  .strict();
export type PatchGoalDraftResponseEvent = z.infer<typeof PatchGoalDraftResponseEvent>;

// ---------------------------------------------------------------------------
// Terminal sessions (spec/02 § Terminal sessions, spec/03 § Terminal sessions,
// spec/14 § Terminal).
//
// A shell on the HOST, driven from a surface. The host owns the
// project filesystem, so it owns the shell — this is the only route a surface
// has to `git clone` a repo onto the host, run an install, or look at what is
// actually on disk. The surface mints the `sessionId`; the hub stamps
// `forSurfaceId` on each surface→host frame so the host streams output back
// to that one surface (never fanned out).
//
// NO PTY: pipes only (no native module in the host image). Raw stdin in, raw
// stdout/stderr chunks out — the host interprets nothing except the one
// completion sentinel it injects itself, which it strips from stdout and
// reports as `patch.terminal.command-exit`. With no prompt and no echo, that
// frame is the ONLY thing that says a command finished.

export const PatchTerminalOpenEvent = z
  .object({
    type: z.literal('patch.terminal.open'),
    /** Surface-minted session id; every later frame correlates on it. */
    sessionId: z.string().min(1),
    /** The host the shell starts on — a terminal is a shell on ONE host. */
    ...hostIdField,
    /**
     * Absolute host-side directory the shell starts in. Validated exactly
     * like a chat spawn — a NAMED folder that does not exist on the host is a
     * loud `folder_not_found`, never a shell started somewhere else instead.
     *
     * OMITTED is a different, explicit request: "a shell anywhere I can work".
     * The host starts it in its own home and reports the real directory in
     * `patch.terminal.ready.cwd`. This is what the NEW-CHAT terminal uses —
     * there is no folder yet (that is the whole reason you want a shell: to
     * clone one onto the host), so demanding one would make the terminal
     * useless exactly when it is needed.
     */
    folder: z.string().min(1).optional(),
    /**
     * Ask for a REAL pseudo-terminal of this size instead of the pipe shell
     * (spec/02 § Terminal sessions — PTY sessions). A PTY session echoes, prints
     * a prompt, and runs full-screen programs; its bytes are raw terminal
     * output for an emulator to draw, so it carries no completion sentinel and
     * reports no `command-exit`. Omitted = the pipe shell, unchanged.
     *
     * The host confirms the kind it opened on `ready.pty`. A surface that
     * asked for a PTY and got a ready without `pty: true` must refuse the
     * session, not draw a pipe shell into an emulator (NO FALLBACK).
     */
    pty: z
      .object({
        cols: z.number().int().min(1).max(1000),
        rows: z.number().int().min(1).max(1000),
      })
      .strict()
      .optional(),
    /** Stamped by the hub — the surface the output stream routes back to. */
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalOpenEvent = z.infer<typeof PatchTerminalOpenEvent>;

/**
 * The emulator drawing a PTY session changed size (a rotation, the keyboard
 * opening). The host sets the pseudo-terminal's window size, which is what
 * sends the foreground program its SIGWINCH. Routed by session like `input`.
 * Meaningless for a pipe session, which has no window: the host refuses it
 * with `not_a_pty` rather than pretending to have resized something.
 */
export const PatchTerminalResizeEvent = z
  .object({
    type: z.literal('patch.terminal.resize'),
    sessionId: z.string().min(1),
    cols: z.number().int().min(1).max(1000),
    rows: z.number().int().min(1).max(1000),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalResizeEvent = z.infer<typeof PatchTerminalResizeEvent>;

export const PatchTerminalInputEvent = z
  .object({
    type: z.literal('patch.terminal.input'),
    sessionId: z.string().min(1),
    /** Raw bytes for the shell's stdin, written verbatim (newline included). */
    data: z.string(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalInputEvent = z.infer<typeof PatchTerminalInputEvent>;

export const PatchTerminalSignalEvent = z
  .object({
    type: z.literal('patch.terminal.signal'),
    sessionId: z.string().min(1),
    /**
     * Delivered to the shell's PROCESS GROUP so it interrupts the foreground
     * command without killing the session (Ctrl-C semantics).
     */
    signal: z.literal('SIGINT'),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalSignalEvent = z.infer<typeof PatchTerminalSignalEvent>;

export const PatchTerminalCloseEvent = z
  .object({
    type: z.literal('patch.terminal.close'),
    sessionId: z.string().min(1),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalCloseEvent = z.infer<typeof PatchTerminalCloseEvent>;

export const PatchTerminalReadyEvent = z
  .object({
    type: z.literal('patch.terminal.ready'),
    sessionId: z.string().min(1),
    /** The resolved working directory the shell actually started in. */
    cwd: z.string().min(1),
    /**
     * `true` when the session is a real pseudo-terminal (the open asked for
     * `pty` and this host supports it). Absent = a pipe shell.
     */
    pty: z.boolean().optional(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalReadyEvent = z.infer<typeof PatchTerminalReadyEvent>;

export const PatchTerminalOutputEvent = z
  .object({
    type: z.literal('patch.terminal.output'),
    sessionId: z.string().min(1),
    stream: z.enum(['stdout', 'stderr']),
    /** Raw chunk exactly as read off the pipe. */
    data: z.string(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalOutputEvent = z.infer<typeof PatchTerminalOutputEvent>;

export const PatchTerminalCommandExitEvent = z
  .object({
    type: z.literal('patch.terminal.command-exit'),
    sessionId: z.string().min(1),
    /**
     * Exit status of the command that just finished, so the surface can say
     * whether it worked. A pipe shell echoes nothing and prints no prompt, so
     * without this frame a command that produced no output (`cd`, `export`,
     * `mkdir`) is indistinguishable from one still running — or from a session
     * wedged by something reading stdin.
     */
    code: z.number().int(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalCommandExitEvent = z.infer<typeof PatchTerminalCommandExitEvent>;

export const PatchTerminalExitEvent = z
  .object({
    type: z.literal('patch.terminal.exit'),
    sessionId: z.string().min(1),
    /** Shell exit code, or null when the session was signalled/killed. */
    code: z.number().nullable(),
    /** Why the session ended — rendered inline in the drawer. */
    reason: z.enum(['shell_exit', 'closed', 'idle_timeout', 'daemon_shutdown']),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalExitEvent = z.infer<typeof PatchTerminalExitEvent>;

export const PatchTerminalErrorEvent = z
  .object({
    type: z.literal('patch.terminal.error'),
    sessionId: z.string().min(1),
    // `folder_not_found` — the folder does not exist on the host (NO
    // FALLBACK). `unknown_session` — input / signal / close for a session the
    // host does not have (e.g. after a host restart). `internal` — an
    // unexpected spawn failure.
    //
    // `pty_unavailable` — a PTY was asked for and this host cannot make one
    // (the helper that allocates it, `python3`, is missing or failed). Never
    // answered with a pipe shell instead. `not_a_pty` — a resize for a pipe
    // session.
    code: z.enum([
      'folder_not_found',
      'unknown_session',
      'internal',
      'pty_unavailable',
      'not_a_pty',
    ]),
    message: z.string(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchTerminalErrorEvent = z.infer<typeof PatchTerminalErrorEvent>;

// A browser host asks its own authenticated Patch server to sign one outbound
// authority. The deployment private key never crosses the host link.
export const WebBotAuthSignRequestEvent = z
  .object({
    type: z.literal('web_bot_auth.sign_request'),
    hostId: z.string().min(1),
    requestId: z.string().min(1),
    authority: z.string().min(1),
    directoryUrl: z.string().url(),
  })
  .strict();
export type WebBotAuthSignRequestEvent = z.infer<typeof WebBotAuthSignRequestEvent>;

export const WebBotAuthSignResponseEvent = z
  .object({
    type: z.literal('web_bot_auth.sign_response'),
    hostId: z.string().min(1),
    requestId: z.string().min(1),
    ok: z.boolean(),
    result: z
      .object({ headers: z.record(z.string()) })
      .strict()
      .optional(),
    error: z
      .object({ code: z.string().min(1), message: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();
export type WebBotAuthSignResponseEvent = z.infer<typeof WebBotAuthSignResponseEvent>;

// ---------------------------------------------------------------------------
// Cross-host audio relay over the host link (spec/07-voice-app.md § Voice is
// a per-host capability, spec/03-wire-protocol.md § Audio relay over the
// host link).
//
// A chat's voice runs on whichever host owns the chat, but a host is never
// itself internet-reachable (spec/01-server.md § WebSocket hub — it only
// dials out), so the server tunnels every frame of the session over the
// outbound link the host already holds, tagged by `sessionId`, and the host
// bridges them to its own loopback audio WSS
// (`ws://127.0.0.1:<audioPort>/audio/:sessionId`) exactly as if a surface had
// dialled it directly — `audio/server.ts` is unaware of the tunnel.
//
// Shaped like `patch.terminal.*` (open/frame/close over a session-scoped
// correlator) — same underlying problem, a persistent byte stream multiplexed
// over frames — with one addition: `frame.binary` marks whether the inner WS
// frame it carries was text or binary, because a voice session's inner stream
// mixes BOTH (JSON control frames and raw PCM16) on one socket, unlike a
// browser tunnel's byte-opaque TCP stream. There is no separate streamId:
// `sessionId` alone correlates every frame, and it is already unique and
// TTL-bounded (`AUDIO_SESSION_ROUTE_TTL_MS` in audio-relay.ts).
//
// Lifecycle: `open` (server → host) → `ready` (informational; the server
// does not wait for it — frames sent before the local bridge is open are
// queued on the host side) → any number of `frame` in EITHER direction → `close` from
// either side, or `error` (host → server) if the local bridge could not be
// made at all (e.g. voice is not installed on that host).

export const PatchAudioRelayOpenEvent = z
  .object({
    type: z.literal('patch.audio_relay.open'),
    sessionId: z.string().min(1),
  })
  .strict();
export type PatchAudioRelayOpenEvent = z.infer<typeof PatchAudioRelayOpenEvent>;

/** Informational: the host's local bridge socket is open. Nothing waits on this. */
export const PatchAudioRelayReadyEvent = z
  .object({
    type: z.literal('patch.audio_relay.ready'),
    sessionId: z.string().min(1),
  })
  .strict();
export type PatchAudioRelayReadyEvent = z.infer<typeof PatchAudioRelayReadyEvent>;

/** One inner WS frame's bytes, base64, in either direction. `binary` preserves the inner frame's own text/binary kind. */
export const PatchAudioRelayFrameEvent = z
  .object({
    type: z.literal('patch.audio_relay.frame'),
    sessionId: z.string().min(1),
    data: z.string(),
    binary: z.boolean(),
  })
  .strict();
export type PatchAudioRelayFrameEvent = z.infer<typeof PatchAudioRelayFrameEvent>;

/**
 * Either side ending the bridge, with the close its own socket saw: the code
 * and reason travel across, so the far end closes the same way. A close the
 * host means as an end (`ended_by_agent`, `transferred`) reaches the device as
 * that, never as a bare close the device would take for a dropped line.
 */
export const PatchAudioRelayCloseEvent = z
  .object({
    type: z.literal('patch.audio_relay.close'),
    sessionId: z.string().min(1),
    code: z.number().int(),
    reason: z.string(),
  })
  .strict();
export type PatchAudioRelayCloseEvent = z.infer<typeof PatchAudioRelayCloseEvent>;

/**
 * Close a relayed socket the way its far end closed: with the same code and
 * reason, or bare when the far end's code is one a close frame can only
 * report, never send (1005 no status, 1006 abnormal, 1015 TLS).
 */
export function closeAsRelayed(
  socket: { close(code?: number, reason?: string): void },
  code: number,
  reason: string,
): void {
  const sendable =
    (code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) ||
    (code >= 3000 && code <= 4999);
  if (sendable) socket.close(code, reason);
  else socket.close();
}

/**
 * NO FALLBACK: the host's local bridge connection failed (its own audio WSS
 * refused the connection, or isn't listening at all — voice is an optional
 * component, spec/02 § Optional components). The server turns this into the
 * surface-facing `audio.error {code: 'host_unreachable'}`, never a silent
 * retry against a different pipeline.
 */
export const PatchAudioRelayErrorEvent = z
  .object({
    type: z.literal('patch.audio_relay.error'),
    sessionId: z.string().min(1),
    code: z.literal('connect_failed'),
    message: z.string().min(1),
  })
  .strict();
export type PatchAudioRelayErrorEvent = z.infer<typeof PatchAudioRelayErrorEvent>;

// ---------------------------------------------------------------------------
// Folder browsing RPC (spec/04-chats-and-folders.md § Browsing (directory
// listing)): server → host → on-disk listing.
//
// `patch.folders.browse.request` is server-originated: it backs
// `GET /api/folders/browse?dir=<abs>` — the new-chat / schedule-editor folder
// BROWSER (spec/15 § New chat flow → "Folder browser"). The host owns the
// project filesystem and is the only party that can list it, so the server
// round-trips this RPC exactly like `patch.skills.*` (requestId-correlated).
//
// Given a `dir` the host returns that directory's CHILD DIRECTORIES ONLY
// (name + absolute path; files are never listed — a chat targets a folder, not
// a file). With no `dir` the host returns its browsable ROOTS (the published
// folder list) as the entries, i.e. the top of the tree.
//
// CONFINEMENT (NO FALLBACK): listing is confined to the host's designated
// project roots. A `dir` that resolves outside every root — including `.`/`..`
// traversal escaping a root — yields `folder_not_found`, never a listing of `/`
// or a home directory. This is the flip side of the flat `folders.list`
// shortcut: browse lets a surface drill INTO the tree; `folders.list` is the
// one-tap common case.

export const FolderBrowseEntry = z
  .object({
    /** Directory basename, for display in the tree. */
    name: z.string().min(1),
    /** Absolute host-side path — what a subsequent browse/spawn targets. */
    path: z.string().min(1),
  })
  .strict();
export type FolderBrowseEntry = z.infer<typeof FolderBrowseEntry>;

export const PatchFoldersBrowseRequestEvent = z
  .object({
    type: z.literal('patch.folders.browse.request'),
    requestId: z.string().min(1),
    /**
     * The host whose filesystem is browsed. Browsing is addressed to ONE host
     * at a time — the one whose picker group the user is in (spec/04
     * § Browsing). It is never the surface's own filesystem, even on desktop.
     */
    ...hostIdField,
    ...forSurfaceIdField,
    /**
     * Absolute directory to list. Omitted → the host returns its browsable
     * roots (the published folder list) as `entries`, with `dir`/`parent` null.
     */
    dir: z.string().min(1).optional(),
    /**
     * Create `dir` (and any missing parents) on the host before listing it.
     * Needs `dir`. An existing directory is simply listed.
     */
    create: z.boolean().optional(),
  })
  .strict();
export type PatchFoldersBrowseRequestEvent = z.infer<typeof PatchFoldersBrowseRequestEvent>;

export const PatchFoldersBrowseResponseEvent = z
  .object({
    type: z.literal('patch.folders.browse.response'),
    requestId: z.string().min(1),
    /** Echoes the host that answered, so a surface cannot mis-file a listing. */
    ...hostIdField,
    ok: z.boolean(),
    /**
     * The directory that was listed (absolute), or `null` for the roots view
     * (the request carried no `dir`). Present when `ok`.
     */
    dir: z.string().nullable().optional(),
    /**
     * The parent directory to navigate "up" to (absolute), always still within
     * a confining root; `null` when `dir` is a root itself or for the roots
     * view (already at the top — "up" goes back to the roots list).
     */
    parent: z.string().nullable().optional(),
    /** Child directories of `dir` (or the roots), sorted by name. */
    entries: z.array(FolderBrowseEntry).optional(),
    error: z
      .object({
        // `folder_not_found` — the dir does not exist OR escaped every project
        // root (the confinement rejection; NO FALLBACK). `internal` — an
        // unexpected host-side failure reading the directory.
        // `still_opening` — the read has not returned yet; ask again shortly.
        // `permission_denied` — macOS refused.
        code: z.enum(['folder_not_found', 'internal', 'still_opening', 'permission_denied']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchFoldersBrowseResponseEvent = z.infer<typeof PatchFoldersBrowseResponseEvent>;

// ---------------------------------------------------------------------------
// Session history RPC (spec/02-host.md § Session history): server → host.
//
// A provider keeps its own per-chat session data (for Claude Code, its transcripts and the files written
// beside them) under the chat's dir on the host. `patch.session_history.request` asks the host that holds
// it how much there is (`sizes`, split by the chat's status), or to clear it (`clear`, by scope). Patch's
// own record of a chat is never touched: a cleared chat stays readable, but resuming it ends in the
// lost-session path. requestId-correlated like `patch.folders.browse.*`.

export const SessionHistoryScope = z.enum(['archived', 'archived-and-errored', 'all-idle']);
export type SessionHistoryScope = z.infer<typeof SessionHistoryScope>;

const ByteCount = z.number().int().nonnegative();

/** Bytes of provider session data on a host, by the status of the chat that holds it, and how many chats' data could not be read. */
export const SessionHistorySizes = z
  .object({ active: ByteCount, archived: ByteCount, errored: ByteCount, unreadable: ByteCount })
  .strict();
export type SessionHistorySizes = z.infer<typeof SessionHistorySizes>;

/** A chat whose session data was left in place: still in use, or clearing it failed. */
export const SessionHistorySkip = z
  .object({
    chatId: z.string().min(1),
    reason: z.enum(['in_use', 'failed']),
    message: z.string().optional(),
  })
  .strict();
export type SessionHistorySkip = z.infer<typeof SessionHistorySkip>;

export const SessionHistoryCleared = z
  .object({
    bytesFreed: ByteCount,
    chatsCleared: z.number().int().nonnegative(),
    skipped: z.array(SessionHistorySkip),
  })
  .strict();
export type SessionHistoryCleared = z.infer<typeof SessionHistoryCleared>;

export const PatchSessionHistoryRequestEvent = z
  .object({
    type: z.literal('patch.session_history.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    ...forSurfaceIdField,
    op: z.enum(['sizes', 'clear']),
    /** Which chats to clear. Required for `clear`, absent for `sizes`. */
    scope: SessionHistoryScope.optional(),
  })
  .strict();
export type PatchSessionHistoryRequestEvent = z.infer<typeof PatchSessionHistoryRequestEvent>;

export const PatchSessionHistoryResponseEvent = z
  .object({
    type: z.literal('patch.session_history.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    ok: z.boolean(),
    /** Answer to `sizes`. */
    sizes: SessionHistorySizes.optional(),
    /** Answer to `clear`. */
    cleared: SessionHistoryCleared.optional(),
    error: z
      .object({ code: z.enum(['invalid', 'internal']), message: z.string() })
      .strict()
      .optional(),
  })
  .strict();
export type PatchSessionHistoryResponseEvent = z.infer<typeof PatchSessionHistoryResponseEvent>;

// ---------------------------------------------------------------------------
// Files (spec/03 § Files): one service by absolute path on the host that owns
// the disk. Nothing is relative to a chat. The host's user can already open a
// shell, which reaches every file they can, so the service is not confined to
// the project roots; its gate is the host-addressed one every RPC has.
//
// A path is absolute and already normal (no `.`/`..`, no doubled or trailing
// slash); anything else is `path_invalid`, never resolved against something the
// surface did not name. Writes carry the `version` (SHA-256 of the bytes) they
// were based on, so a file that changed on disk is `conflict`, never
// overwritten. Nothing overwrites on create/rename and nothing recurses.

export const HostFilesEntry = z
  .object({
    /** A bare filename. */
    name: z.string().min(1),
    /** Symlinks are reported as what they point at; a dangling one is `other`. */
    type: z.enum(['file', 'dir', 'other']),
    size: z.number().int().nonnegative().optional(),
  })
  .strict();
export type HostFilesEntry = z.infer<typeof HostFilesEntry>;

export const HostFilePlace = z
  .object({
    kind: z.enum(['skills', 'claude', 'project', 'home', 'root']),
    label: z.string().min(1),
    path: z.string().min(1),
  })
  .strict();
export type HostFilePlace = z.infer<typeof HostFilePlace>;

/** An agent started (`editing`) or finished (`done`) writing a path. */
export const HostFileActivityState = z.enum(['editing', 'done']);
export type HostFileActivityState = z.infer<typeof HostFileActivityState>;

export const HostFileChange = z
  .object({
    path: z.string().min(1),
    chatId: z.string().min(1),
    state: HostFileActivityState,
    at: z.number(),
  })
  .strict();
export type HostFileChange = z.infer<typeof HostFileChange>;

export const PatchHostFilesRequestEvent = z
  .object({
    type: z.literal('patch.host_files.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /**
     * `list` one level; `read` text; `write` an existing file; `create` an empty
     * file; `mkdir` one directory; `rename` to `to`; `delete` one file, link or
     * empty directory; `raw` a file's bytes, any type, for previews; `head` a path's git HEAD content; `status` the paths
     * under `path` that differ from HEAD; `places` where to start; `recent` the
     * agent-change list; `tail` the last bytes of a file (the host log).
     */
    op: z.enum([
      'list',
      'read',
      'write',
      'create',
      'mkdir',
      'rename',
      'delete',
      'raw',
      'head',
      'status',
      'places',
      'recent',
      'tail',
    ]),
    /**
     * Asked by a chat's agent (protocol 30; an older host would drop this and act, so it is sent none).
     * `resolve` does nothing but answer with what `path` and `to` come to on this disk. `run` acts, and only
     * where they are that already.
     */
    forAgent: z.enum(['resolve', 'run']).optional(),
    /** Absolute, normalised. Omitted only on `list` (= home), `places` and `recent`. */
    path: z.string().min(1).optional(),
    /** `rename` only: the absolute destination. */
    to: z.string().min(1).optional(),
    /** `write` only: the whole new content, UTF-8. */
    content: z.string().optional(),
    /** `write` only: the `version` the edit started from. */
    baseVersion: z.string().min(1).optional(),
    /** `tail` only: how many trailing bytes, cut to a line boundary. */
    tailBytes: z.number().int().positive().optional(),
  })
  .strict();
export type PatchHostFilesRequestEvent = z.infer<typeof PatchHostFilesRequestEvent>;
export type HostFileOp = PatchHostFilesRequestEvent['op'];

export const PatchHostFilesResponseEvent = z
  .object({
    type: z.literal('patch.host_files.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    ok: z.boolean(),
    /** The absolute path acted on (the resolved home for a path-less `list`). */
    path: z.string().optional(),
    /** What a `rename`'s destination comes to, when that is what was asked. */
    to: z.string().optional(),
    /** `list`: the parent directory, `null` at `/`. */
    parent: z.string().nullable().optional(),
    /** `list`: directories first, then by name. */
    entries: z.array(HostFilesEntry).optional(),
    /** `read`, `head`, `tail`: UTF-8 content. */
    content: z.string().optional(),
    size: z.number().int().nonnegative().optional(),
    /** `raw`: the file's bytes, base64. */
    dataBase64: z.string().optional(),
    /** `read`, `write`, `raw`, `head`: SHA-256 (hex) of the bytes. */
    version: z.string().optional(),
    /** `head`: false when the path is not in a repository or not in HEAD. */
    hasBaseline: z.boolean().optional(),
    /** `status`: false when `path` is not inside a repository. */
    repo: z.boolean().optional(),
    /** `status`: absolute paths that differ from HEAD. */
    changed: z.array(z.string()).optional(),
    /** `status`: the cap stopped the list. */
    truncated: z.boolean().optional(),
    /** `places`: the host user's home. */
    home: z.string().optional(),
    places: z.array(HostFilePlace).optional(),
    /** `recent`: newest first, one per path. */
    changes: z.array(HostFileChange).optional(),
    error: z
      .object({
        /**
         * - `path_invalid` — not absolute / not normalised, or a missing field (→ 400).
         * - `not_found` — nothing at that path, or a create's parent (→ 404).
         * - `not_a_directory` — `list` of a file (→ 400).
         * - `not_a_file` — a file op on a directory or special file (→ 400).
         * - `exists` — `create`/`mkdir`/`rename` onto an occupied path (→ 409).
         * - `not_empty` — `delete` of a directory with contents (→ 409).
         * - `too_large` — over the size cap (→ 413).
         * - `binary` — not UTF-8 text (→ 415).
         * - `conflict` — `write` whose `baseVersion` is not what is on disk (→ 409).
         * - `permission_denied` — the host's user cannot do it, or an agent asked for the host's key files (→ 403).
         * - `internal` — anything else (→ 502).
         */
        code: z.enum([
          'path_invalid',
          'not_found',
          'not_a_directory',
          'not_a_file',
          'exists',
          'not_empty',
          'too_large',
          'binary',
          'conflict',
          'permission_denied',
          'internal',
        ]),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchHostFilesResponseEvent = z.infer<typeof PatchHostFilesResponseEvent>;

/**
 * The files open in an editor on this host, as a whole list that replaces the last one: from a
 * surface, its own; from the server to the host, those of every connected surface together. The
 * host watches exactly these (spec/02 § Open files).
 */
export const PatchHostFilesOpenEvent = z
  .object({
    type: z.literal('patch.host_files.open'),
    ...hostIdField,
    /** Absolute, normalised. */
    paths: z.array(z.string().min(1)),
  })
  .strict();
export type PatchHostFilesOpenEvent = z.infer<typeof PatchHostFilesOpenEvent>;

/**
 * Host → every surface of the account: a create, write, rename (sent for both
 * paths) or delete went through the service, or an open file changed on disk. A
 * surface holding the path or its folder re-reads it.
 */
export const PatchHostFileChangedEvent = z
  .object({
    type: z.literal('patch.host_file_changed'),
    ...hostIdField,
    path: z.string().min(1),
    /** The file's `version` now: a surface already holding that content has nothing to re-read. */
    version: z.string().optional(),
    at: z.number(),
  })
  .strict();
export type PatchHostFileChangedEvent = z.infer<typeof PatchHostFileChangedEvent>;

/**
 * Host → every surface of the account, whichever chat it shows: an agent
 * started or finished writing `path` (spec/02 § Agent changes). Either state
 * tells an open editor to re-read.
 */
export const PatchHostFileActivityEvent = z
  .object({
    type: z.literal('patch.host_file_activity'),
    ...hostIdField,
    path: z.string().min(1),
    chatId: z.string().min(1),
    state: HostFileActivityState,
    at: z.number(),
  })
  .strict();
export type PatchHostFileActivityEvent = z.infer<typeof PatchHostFileActivityEvent>;

// ---------------------------------------------------------------------------
// Voiceprints (spec/16 § Who is speaking): the server asks the Manager's home
// host to turn a recorded sample into a voiceprint, or for the voices its
// devices heard lately, so Settings can enrol a person. One request, one answer.
// ---------------------------------------------------------------------------

export const PatchVoiceprintRequestEvent = z
  .object({
    type: z.literal('patch.voiceprint.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** `embed` the sample in `pcm`, or list the `recent` voices this host's devices heard. */
    op: z.enum(['embed', 'recent']),
    /** `embed` only: base64 PCM16 mono at 16 kHz. */
    pcm: z.string().min(1).optional(),
  })
  .strict();
export type PatchVoiceprintRequestEvent = z.infer<typeof PatchVoiceprintRequestEvent>;

export const PatchVoiceprintResponseEvent = z
  .object({
    type: z.literal('patch.voiceprint.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    ok: z.boolean(),
    /** `embed`: the sample's voiceprint. */
    voiceprint: z.array(z.number()).length(VOICEPRINT_DIM).optional(),
    /** `embed`: seconds of audio the voiceprint came from. */
    seconds: z.number().nonnegative().optional(),
    /** `recent`: newest first. */
    recent: z.array(RecentVoice).optional(),
    error: z
      .object({
        /**
         * - `too_short` — under the speech a voiceprint needs (→ 400).
         * - `voice_component_missing` — this host cannot compute voiceprints (→ 503).
         * - `internal` — anything else (→ 502).
         */
        code: z.enum(['too_short', 'voice_component_missing', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchVoiceprintResponseEvent = z.infer<typeof PatchVoiceprintResponseEvent>;

// ---------------------------------------------------------------------------
// MCP Apps (SEP-1865) — a tool's UI template and the calls its UI makes
//
// A chat's tool result may belong to an MCP server whose tool declares
// `_meta.ui.resourceUri`. The surface asks the chat's host for that template
// (`resource`) and renders it in a sandboxed frame; the frame's buttons call
// tools on the same server (`call`). The host is the MCP client — it connects
// to the server the same way the chat's agent does. One request, one answer,
// over REST like host files.
// ---------------------------------------------------------------------------

export const PatchMcpAppRequestEvent = z
  .object({
    type: z.literal('patch.mcp_app.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** The chat the tool call happened in: its folder decides which servers exist. */
    chatId: z.string().min(1),
    /** `resource`: the UI template for `tool`. `call`: run `tool` for the UI. */
    op: z.enum(['resource', 'call']),
    /** The MCP server's name, without the `mcp__` prefix. */
    server: z.string().min(1),
    /** The tool's own name on that server, without the `mcp__<server>__` prefix. */
    tool: z.string().min(1),
    /** `call` only. */
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type PatchMcpAppRequestEvent = z.infer<typeof PatchMcpAppRequestEvent>;

export const PatchMcpAppResponseEvent = z
  .object({
    type: z.literal('patch.mcp_app.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    ok: z.boolean(),
    /** `resource`: false when the tool declares no UI (a plain tool). */
    hasUi: z.boolean().optional(),
    /** `resource`: the template's HTML. */
    html: z.string().optional(),
    /** `resource`: the template's `_meta.ui` (csp, permissions, prefersBorder, domain). */
    uiMeta: z.record(z.string(), z.unknown()).optional(),
    /** `call`: the server's CallToolResult, untouched. */
    result: z.record(z.string(), z.unknown()).optional(),
    error: z
      .object({
        code: z.enum([
          'server_not_found',
          'tool_not_found',
          'not_app_visible',
          'bad_resource',
          'server_failed',
        ]),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchMcpAppResponseEvent = z.infer<typeof PatchMcpAppResponseEvent>;

// ---------------------------------------------------------------------------
// Fetching one blob's bytes (spec/04 § History — blobs)
//
// Replay sends tool output as a REFERENCE, never a body, because tool output
// is 85-99% of a long chat's bytes and every one of those rows draws
// collapsed. These two events are how a body is fetched when the reader
// actually opens one, behind `GET /api/chats/:chatId/blob/:sha`.
//
// The sha IS the content, so a fetched blob can never go stale: the server
// serves it `immutable`, and a surface that has one never asks again — which
// is also why restarting the app does not re-download a single picture or
// tool result it already holds.

/** Ceiling on one blob transfer. The largest blob on this account is 3.9 MB
 *  and p99 is 664 KB, so this is generous headroom while staying far below
 *  the WebSocket frame limit and well clear of the server's memory. */
export const BLOB_FETCH_LIMIT_BYTES = 16 * 1024 * 1024;

export const PatchBlobRequestEvent = z
  .object({
    type: z.literal('patch.blob.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** Which chat the reader is looking at — the host that owns it answers. */
    chatId: z.string().min(1),
    /** Content hash of the wanted blob, as carried on the reference. */
    sha: z.string().regex(/^[0-9a-f]{64}$/),
    /**
     * What the hash names. Absent is a chat blob (a tool result or a picture in the chat's log);
     * `context` is text the agent was handed (a CLAUDE.md, a memory file), which the host holds in
     * its content store and the server relays without keeping (BUILD-PLAN § 2).
     */
    kind: z.literal('context').optional(),
  })
  .strict();
export type PatchBlobRequestEvent = z.infer<typeof PatchBlobRequestEvent>;

export const PatchBlobResponseEvent = z
  .object({
    type: z.literal('patch.blob.response'),
    requestId: z.string().min(1),
    /** Echoes the host that answered. */
    ...hostIdField,
    ok: z.boolean(),
    /** What the bytes are, so the server can set `Content-Type` honestly. */
    mime: z.string().min(1).optional(),
    /** The blob itself, base64 — this wire is JSON and a blob is binary. */
    data: z.string().optional(),
    error: z
      .object({
        /**
         * - `not_found` — this host holds no blob with that sha (→ 404).
         * - `too_large` — over `BLOB_FETCH_LIMIT_BYTES` (→ 413).
         * - `internal` — anything else on disk (→ 502).
         */
        code: z.enum(['not_found', 'too_large', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchBlobResponseEvent = z.infer<typeof PatchBlobResponseEvent>;

// ---------------------------------------------------------------------------
// Read aloud: one message's text spoken by the host's own voice engine (Kokoro
// or ElevenLabs, whichever Settings chose) and returned as a WAV clip, so a
// phone plays an AI voice rather than its built-in one. Same request/response
// shape as a blob fetch; the server turns it into `POST /api/chats/:id/tts`.
// ---------------------------------------------------------------------------

/** Longest text one clip may carry, so a runaway reply cannot pin the engine. */
export const TTS_CLIP_MAX_CHARS = 6000;

export const PatchTtsRequestEvent = z
  .object({
    type: z.literal('patch.tts.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** Plain text to speak (markdown already stripped by the surface). */
    text: z.string().min(1).max(TTS_CLIP_MAX_CHARS),
  })
  .strict();
export type PatchTtsRequestEvent = z.infer<typeof PatchTtsRequestEvent>;

export const PatchTtsResponseEvent = z
  .object({
    type: z.literal('patch.tts.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    ok: z.boolean(),
    /** `audio/wav` on success. */
    mime: z.string().min(1).optional(),
    /** The clip, base64 — this wire is JSON and a clip is binary. */
    data: z.string().optional(),
    error: z
      .object({
        /** `unavailable` — no voice engine ready (→ 503); `internal` — it failed (→ 502). */
        code: z.enum(['unavailable', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchTtsResponseEvent = z.infer<typeof PatchTtsResponseEvent>;

// ---------------------------------------------------------------------------
// Host search (surface ↔ host), spec/02 § Searching, spec/03 § Host search.
//
// Content and name search under one absolute directory, on the host that owns
// it. A SESSION like a terminal's, not one request and one answer: the surface
// mints `searchId`, the hub stamps `forSurfaceId` so results stream back to the
// asking surface alone, and the host answers with zero or more
// `patch.host_search.result` batches followed by exactly one
// `patch.host_search.done`. `patch.host_search.cancel` ends it early — the host
// stops and sends no further frames for that `searchId`, not even `done`.

export const HostSearchMatch = z
  .object({
    /** Relative to the search root, or absolute for a project outside it (`outsideProjects`). */
    path: z.string().min(1),
    /** 1-based. */
    line: z.number().int().positive(),
    /** 1-based column the match starts at. */
    column: z.number().int().positive(),
    /** The matched line's text, for the results list — never more than one line. */
    preview: z.string(),
  })
  .strict();
export type HostSearchMatch = z.infer<typeof HostSearchMatch>;

export const PatchHostSearchRequestEvent = z
  .object({
    type: z.literal('patch.host_search.request'),
    /** Surface-minted; every later frame (including `done`) correlates on it. */
    searchId: z.string().min(1),
    ...hostIdField,
    /** Absolute, canonical directory to search under. */
    root: z.string().min(1),
    /** `content`: lines containing `query`; `names`: files whose path fuzzy-matches it. */
    kind: z.enum(['content', 'names']),
    /** A plain substring for `content`, never a regex. */
    query: z.string().min(1),
    /** `content` only. */
    caseSensitive: z.boolean().optional(),
    /**
     * `names` only: the surface's name-search session. The host lists the files
     * under `root` once per `indexId` and reuses that list for the session's
     * later keystrokes, until `patch.host_search.close` or a different `root`.
     */
    indexId: z.string().min(1).optional(),
    /** `names` only: also answer with folders (`patch.host_search.result` `folders`). */
    folders: z.boolean().optional(),
    /**
     * `names` only: an absolute folder under `root` whose matches come before every other, however
     * many others match. Outside `root`, or `root` itself or a folder holding it, it changes nothing.
     */
    first: z.string().min(1).optional(),
    /**
     * Also search the host's project folders that are not under `root`. What they hold comes back as
     * absolute paths, where everything under `root` is relative to it.
     */
    outsideProjects: z.boolean().optional(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchHostSearchRequestEvent = z.infer<typeof PatchHostSearchRequestEvent>;

export const PatchHostSearchCancelEvent = z
  .object({
    type: z.literal('patch.host_search.cancel'),
    searchId: z.string().min(1),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchHostSearchCancelEvent = z.infer<typeof PatchHostSearchCancelEvent>;

/** The surface ended a name-search session; the host drops its file list. */
export const PatchHostSearchCloseEvent = z
  .object({
    type: z.literal('patch.host_search.close'),
    ...hostIdField,
    indexId: z.string().min(1),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchHostSearchCloseEvent = z.infer<typeof PatchHostSearchCloseEvent>;

export const PatchHostSearchResultEvent = z
  .object({
    type: z.literal('patch.host_search.result'),
    searchId: z.string().min(1),
    /** `content`: a batch of hits. */
    matches: z.array(HostSearchMatch).optional(),
    /** `names`: the best matches, best first, relative to the root (absolute for a project outside it). Each later frame replaces the one before. */
    files: z.array(z.string().min(1)).optional(),
    /** `names`, when asked for: the best matching folders, best first, relative to the root. */
    folders: z.array(z.string().min(1)).optional(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchHostSearchResultEvent = z.infer<typeof PatchHostSearchResultEvent>;

export const PatchHostSearchDoneEvent = z
  .object({
    type: z.literal('patch.host_search.done'),
    searchId: z.string().min(1),
    ok: z.boolean(),
    /** A cap stopped the search before it finished. */
    truncated: z.boolean().optional(),
    error: z
      .object({
        /**
         * - `path_invalid` — `root` not absolute/normalised (→ 400).
         * - `not_found` — nothing at `root` (→ 404).
         * - `not_a_directory` — `root` is a file (→ 400).
         * - `permission_denied` — the host's user cannot read it (→ 403).
         * - `internal` — anything else (→ 502).
         */
        code: z.enum([
          'path_invalid',
          'not_found',
          'not_a_directory',
          'permission_denied',
          'internal',
        ]),
        message: z.string(),
      })
      .strict()
      .optional(),
    forSurfaceId: z.string().min(1).optional(),
  })
  .strict();
export type PatchHostSearchDoneEvent = z.infer<typeof PatchHostSearchDoneEvent>;

// ---------------------------------------------------------------------------
// Claude on Amazon Bedrock (spec/10 § Backend credentials, § Spending caps)
//
// Before storing or re-pointing a Bedrock account the server asks its host to
// check the AWS profile (`patch.aws_profile_check`): it must exist there, and
// where the AWS CLI is installed the host asks it for the profile's current
// credentials, which costs nothing and reaches no model. After every turn and
// one-shot call on a Bedrock account the host reports what it cost
// (`host.account_spend`); the server keeps the month's spend.

/** Server → host: does this AWS profile exist here, and is it signed in? */
export const PatchAwsProfileCheckRequestEvent = z
  .object({
    type: z.literal('patch.aws_profile_check.request'),
    requestId: z.string().min(1),
    ...hostIdField,
    awsProfile: z.string().min(1),
  })
  .strict();
export type PatchAwsProfileCheckRequestEvent = z.infer<typeof PatchAwsProfileCheckRequestEvent>;

/** Host → server: the answer. */
export const PatchAwsProfileCheckResponseEvent = z
  .object({
    type: z.literal('patch.aws_profile_check.response'),
    requestId: z.string().min(1),
    ...hostIdField,
    /** The profile is named in the host's AWS config or credentials. */
    exists: z.boolean(),
    /** Its credentials are current; `null` when the host could not ask (no AWS CLI). */
    signedIn: z.boolean().nullable(),
    /** What the check said, when it failed or found the profile signed out. */
    error: z.string().min(1).optional(),
  })
  .strict();
export type PatchAwsProfileCheckResponseEvent = z.infer<typeof PatchAwsProfileCheckResponseEvent>;

/** Host → server: what one turn or one-shot call on a Bedrock account cost (`total_cost_usd`). */
export const HostAccountSpendEvent = z
  .object({
    type: z.literal('host.account_spend'),
    ...hostIdField,
    accountId: z.string().min(1),
    costUsd: z.number().nonnegative(),
    /** When the turn or call ended, ms-epoch: the month it counts in. */
    at: z.number(),
    /**
     * Unique per spend, so a resend is added once and the host can tell which
     * of its owed spends the server's figure already holds.
     */
    spendId: z.string().min(1),
  })
  .strict();
export type HostAccountSpendEvent = z.infer<typeof HostAccountSpendEvent>;

// ---------------------------------------------------------------------------
// Chat search (spec/03 § Chat search, spec/04 § Search)
//
// `GET /api/chats/search?q=&exclude=` searches every chat on every host —
// names and the full text of what was said — from the server's search index,
// whether or not a chat's host is online. Every chat is searched; `exclude`
// leaves out whole filter groups, and `counts` says how many matches each group
// holds whatever was excluded, so a surface can show a count on every filter.

/** Shortest query (after trimming) a search accepts. */
export const CHAT_SEARCH_MIN_QUERY = 2;
/** Results per page when the caller names no `limit`. */
export const CHAT_SEARCH_DEFAULT_LIMIT = 20;
/** The most results one page may ask for. */
export const CHAT_SEARCH_MAX_LIMIT = 200;
/**
 * The deepest a caller may page (`offset + limit`).
 */
export const CHAT_SEARCH_MAX_DEPTH = 200;

/** A `[start, end)` character range in the string it rides with. */
export const ChatSearchRange = z.tuple([z.number().int().nonnegative(), z.number().int()]);
export type ChatSearchRange = z.infer<typeof ChatSearchRange>;

/**
 * Where a hit is drawn in the chat list — the section a surface would find it
 * under, so a result says where the chat lives as well as what it said.
 */
export const ChatSearchSection = z.enum([
  'manager',
  'pinned',
  'folders',
  'snoozed',
  'hidden',
  'archived',
]);
export type ChatSearchSection = z.infer<typeof ChatSearchSection>;

/**
 * The groups a search can leave out (`exclude`). The Manager is never a search
 * result; pinned and folder chats are `active`.
 */
export const ChatSearchFilter = z.enum(['active', 'snoozed', 'archived', 'hidden']);
export type ChatSearchFilter = z.infer<typeof ChatSearchFilter>;

/** What a fresh search leaves out: hidden chats, mostly automation runs, would crowd the rest. */
export const CHAT_SEARCH_DEFAULT_EXCLUDE: readonly ChatSearchFilter[] = ['hidden'];

export function searchFilterOf(section: ChatSearchSection): ChatSearchFilter | null {
  switch (section) {
    case 'manager':
      return null;
    case 'pinned':
    case 'folders':
      return 'active';
    default:
      return section;
  }
}

/** The matched message, cut down to a window around the match. */
export const ChatSearchSnippet = z
  .object({
    /** A window of the message's text (plain; an ellipsis marks a cut end). */
    text: z.string(),
    /** Every query-term occurrence inside `text`. */
    highlights: z.array(ChatSearchRange),
    role: z.enum(['user', 'assistant']),
    /**
     * The canonical seq of the message — what a surface scrolls the opened chat
     * to. `null` when the host has never numbered it (a turn that has not been
     * replayed since it was written): the chat still opens at its latest
     * message.
     */
    seq: z.number().int().nonnegative().nullable(),
    /** When the message was written (ms epoch), or `null` when unrecorded. */
    createdAt: z.number().int().nullable(),
  })
  .strict();
export type ChatSearchSnippet = z.infer<typeof ChatSearchSnippet>;

export const ChatSearchHit = z
  .object({
    chatId: z.string().min(1),
    hostId: HostId,
    name: z.string().nullable(),
    preview: z.string().nullable(),
    folder: z.string(),
    status: ChatStatus,
    section: ChatSearchSection,
    pinned: z.boolean(),
    snoozedUntil: z.number().int().nullable(),
    /** Sent by servers from before snooze became a timer only; read by no one. */
    snoozeShown: z.boolean().optional(),
    lastUpdated: z.number().int(),
    /**
     * The job that created the chat (spec/08 § Action), filled in by the
     * server from its chat registry; `null` for a chat a person started.
     */
    jobId: z.string().nullable(),
    /** The chat's name matched. Name matches rank above content matches. */
    nameMatch: z.boolean(),
    /** Query-term ranges inside `name` (empty when the name did not match). */
    nameHighlights: z.array(ChatSearchRange),
    /** How many messages in the chat matched. */
    messageMatches: z.number().int().nonnegative(),
    /** The most recent matching message, or `null` for a name-only match. */
    snippet: ChatSearchSnippet.nullable(),
  })
  .strict();
export type ChatSearchHit = z.infer<typeof ChatSearchHit>;

// ---------------------------------------------------------------------------
// Provider keys (server <-> host, spec/02 § Provider keys, spec/03 § Provider
// keys). Set or revoke one of a host's provider keys from Settings → Hosts.
// Surfaces reach it over REST, which round-trips one request to the named
// host. The REQUEST carries a key's value, so it only ever travels server →
// that one host; the RESPONSE carries only the host's key statuses (never a
// value) and is still answered to the one caller over REST, never relayed.

/** `GET /api/chats/search` — one page of merged hits. */
export const ChatSearchResponse = z
  .object({
    query: z.string(),
    hits: z.array(ChatSearchHit),
    /** Hits across every host that answered. */
    total: z.number().int().nonnegative(),
    /** The search found more than `total`: older matches exist that were not counted. */
    totalCapped: z.boolean().optional(),
    /** The `offset` of the next page, or `null` when this is the last. */
    nextOffset: z.number().int().nonnegative().nullable(),
    /** Matches in each filter group, counted before `exclude` is applied. */
    counts: z
      .object({
        active: z.number().int().nonnegative(),
        snoozed: z.number().int().nonnegative(),
        archived: z.number().int().nonnegative(),
        hidden: z.number().int().nonnegative(),
      })
      .strict(),
    /** `null` once the index has caught up; otherwise how far it has got. */
    indexing: ChatSearchIndexing.nullable(),
  })
  .strict();
export type ChatSearchResponse = z.infer<typeof ChatSearchResponse>;

/**
 * The one ordering of search hits: name matches first, then the most recently
 * active chat. Ties break on chatId so pages never overlap.
 */
export function compareChatSearchHits(a: ChatSearchHit, b: ChatSearchHit): number {
  if (a.nameMatch !== b.nameMatch) return a.nameMatch ? -1 : 1;
  if (a.lastUpdated !== b.lastUpdated) return b.lastUpdated - a.lastUpdated;
  return a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0;
}

const SNIPPET_BEFORE = 60;
const SNIPPET_LENGTH = 180;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every occurrence of every term in `text`, merged into sorted disjoint ranges. */
export function highlightRanges(text: string, terms: string[]): ChatSearchRange[] {
  const raw: [number, number][] = [];
  for (const term of terms) {
    // A phrase term has single spaces; let it match any whitespace run in the text.
    const re = new RegExp(escapeRegExp(term).replace(/ /g, '\\s+'), 'gi');
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      raw.push([m.index, m.index + m[0].length]);
      if (m[0].length === 0) re.lastIndex += 1;
    }
  }
  raw.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: ChatSearchRange[] = [];
  for (const r of raw) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * A window of `text` around the first term's first occurrence, whitespace
 * collapsed, with an ellipsis on each cut end and the ranges of every term.
 */
export function makeSnippet(
  text: string,
  terms: string[],
): { text: string; highlights: ChatSearchRange[] } {
  const flat = text.replace(/\s+/g, ' ').trim();
  // Found on `flat` itself, the way `highlightRanges` matches: lower-casing first
  // (`İ` becomes two code units) shifts every index after it.
  const firstTerm = terms[0];
  const first =
    firstTerm === undefined
      ? -1
      : (new RegExp(escapeRegExp(firstTerm).replace(/ /g, '\\s+'), 'i').exec(flat)?.index ?? -1);
  let start = Math.max(0, (first < 0 ? 0 : first) - SNIPPET_BEFORE);
  let end = Math.min(flat.length, start + SNIPPET_LENGTH);
  start = Math.max(0, Math.min(start, end - SNIPPET_LENGTH));
  // Start and end on a word boundary where one is close, so the window does
  // not open or close mid-word.
  if (start > 0) {
    const space = flat.indexOf(' ', start);
    if (space >= 0 && space < (first < 0 ? end : first)) start = space + 1;
  }
  if (end < flat.length) {
    const space = flat.lastIndexOf(' ', end);
    if (space > start && space > (first < 0 ? start : first + (terms[0]?.length ?? 0))) end = space;
  }
  const window = `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
  return { text: window, highlights: highlightRanges(window, terms) };
}

/**
 * A search query as lowercase terms. Whitespace separates terms; a run in
 * double quotes is ONE term matched as an exact phrase (internal whitespace
 * collapsed to single spaces, an unterminated quote runs to the end). Distinct
 * terms only; empty quotes are ignored.
 */
export function parseSearchQuery(query: string): string[] {
  const terms: string[] = [];
  const re = /"([^"]*)(?:"|$)|(\S+)/g;
  for (let m = re.exec(query); m !== null; m = re.exec(query)) {
    const raw = m[1] !== undefined ? m[1] : (m[2] ?? '');
    const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (t.length > 0 && !terms.includes(t)) terms.push(t);
  }
  return terms;
}

// ---------------------------------------------------------------------------
// Voice-note clip transcription (spec/07 § End-to-end voice transport —
// "Voice note (single utterance)")
//
// On mobile a streaming PCM tap isn't available, so the surface records the
// note locally and uploads it as one file to `POST /api/voice/note`. The
// server does not own Whisper — the host does — so it round-trips the clip
// over the host link, correlated by `requestId` exactly like
// `patch.skills.*` / `patch.secrets.*`:
//   - `patch.voice_note.transcribe_request`  — server → host: the m4a clip
//     (base64; the JSON wire codec has no binary frame) for the host to run
//     through its Whisper backend's "uploaded clip" path.
//   - `patch.voice_note.transcribe_response` — host → server: the final
//     transcript, or a typed error (e.g. the `local` faster-whisper backend
//     cannot accept compressed m4a — it takes PCM only).
// The server then injects the transcript as a `chat.input` tagged
// `source: { kind: 'voice-app', surfaceKind: 'mobile' }` (above).

// ---------------------------------------------------------------------------
// Script jobs (spec/08 § Action — `script`)
//
// A job whose action is `script` runs a COMMAND on a host instead of starting a
// chat. The server dispatches the request to the host the action names, exactly
// as it addresses a spawn; the host runs it and reports back. There is no
// chat and no model anywhere in this path — that is the whole point of it.

export const JobExecRequestEvent = z
  .object({
    type: z.literal('job.exec_request'),
    /** The host the command runs on. */
    ...hostIdField,
    /** The job this fire belongs to, echoed back so the run can be logged. */
    jobId: z.string().min(1),
    /** This fire's id — the correlation key for the result. */
    fireId: z.string().min(1),
    /** Absolute host-side directory to run in. Missing → the fire fails. */
    folder: z.string().min(1),
    /** Run through the host's shell, as the host's user. */
    command: z.string().min(1),
    /** Kill and fail after this long. The server always sends it. */
    timeoutMs: z.number().int().min(1000).max(600_000),
    /**
     * The trigger event this fire is answering — the same view its templates
     * render against (`{ payload, now, … }`, plus `gate` once a gate has
     * passed). The host writes it to a file and names it in
     * `PATCH_PAYLOAD_FILE`, so a script can read what it was fired for
     * (spec/08 § The command gets the trigger event).
     */
    payload: z.unknown().optional(),
    /** The chat that wrote the command, which calls Patch as that chat. Absent: a person wrote it. */
    runAs: z
      .object({ chatId: z.string().min(1), restricted: z.literal(true).optional() })
      .strict()
      .optional(),
  })
  .strict();
export type JobExecRequestEvent = z.infer<typeof JobExecRequestEvent>;

export const JobExecResultEvent = z
  .object({
    type: z.literal('job.exec_result'),
    jobId: z.string().min(1),
    fireId: z.string().min(1),
    /** Exit 0 and not timed out. The server writes ok/failed runs from this. */
    ok: z.boolean(),
    /** Null when the command never ran (bad folder) or was killed. */
    exitCode: z.number().int().nullable(),
    /** Wall-clock ms the command took. */
    durationMs: z.number().int().min(0),
    /** Tail of stdout, capped by the host. Empty string when silent. */
    stdout: z.string(),
    /** Tail of stderr, same cap. A quiet command's diagnosis lives here. */
    stderr: z.string(),
    /** Set when the fire failed BEFORE or AROUND the command (spawn error, timeout). */
    error: z.string().optional(),
  })
  .strict();
export type JobExecResultEvent = z.infer<typeof JobExecResultEvent>;

// ---------------------------------------------------------------------------
// Wake host. Retired: jobs no longer wake a sleeping host. Both events are kept
// so a build that still sends one is accepted and ignored rather than refused.

export const HostWakeRequestEvent = z
  .object({
    type: z.literal('host.wake_request'),
    ...hostIdField,
    jobId: z.string().min(1),
    /** When the host should be awake by (ms epoch). */
    at: z.number().int(),
  })
  .strict();
export type HostWakeRequestEvent = z.infer<typeof HostWakeRequestEvent>;

export const HostWakeResultEvent = z
  .object({
    type: z.literal('host.wake_result'),
    jobId: z.string().min(1),
    at: z.number().int(),
    ok: z.boolean(),
    /** Why the wake could not be scheduled. Present when `ok` is false. */
    error: z.string().optional(),
  })
  .strict();
export type HostWakeResultEvent = z.infer<typeof HostWakeResultEvent>;

// ---------------------------------------------------------------------------
// Message hooks (spec/20-hooks.md)
//
// Backing `POST /api/hooks/check`. The server dispatches one of these per
// matching hook, to the CHAT'S OWN host — the gate decides whether a hook
// applies, never where it runs (spec/20-hooks.md § `script`).

export const HookCheckRequestEvent = z
  .object({
    type: z.literal('hook.check_request'),
    ...hostIdField,
    requestId: z.string().min(1),
    hookId: z.string().min(1),
    kind: HookKind,
    script: HookScript.optional(),
    prompt: HookPrompt.optional(),
    timeoutMs: z.number().int().min(1000).max(60_000),
    context: z
      .object({
        message: z.string(),
        /** `user_message` prompt hooks only — the composer's image attachments. */
        images: HookImages.optional(),
        chatId: z.string().min(1),
        folder: z.string().min(1),
        hostId: z.string().min(1),
        specialThread: z.boolean(),
        /** `agent_response` only (spec/20-hooks.md § On the agent's response). */
        toolCallsSummary: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export type HookCheckRequestEvent = z.infer<typeof HookCheckRequestEvent>;

export const HookCheckResultEvent = z
  .object({
    type: z.literal('hook.check_result'),
    requestId: z.string().min(1),
    hookId: z.string().min(1),
    status: z.enum(['ok', 'failed', 'timeout']),
    /** Present only when `status === 'ok'`. */
    decision: HookDecision.optional(),
    analysis: z.string().optional(),
    suggestion: z.string().optional(),
    /** Set when `status` is `'failed'` or `'timeout'`. */
    error: z.string().optional(),
    durationMs: z.number().int().min(0),
  })
  .strict();
export type HookCheckResultEvent = z.infer<typeof HookCheckResultEvent>;

// ---------------------------------------------------------------------------
// Agent-response hooks (spec/20-hooks.md § On the agent's response)
//
// Unlike `user_message` (a surface asks `POST /api/hooks/check` before it
// sends), an `agent_response` check has no surface to ask it — it runs the
// moment a turn settles, on whichever backend the chat happens to be on. The
// HOST is the one thing that has the agent's full reply text and the
// turn's own tool calls without a round trip, so it starts this: one
// `hook.agent_response_check_request` per settled turn, carrying everything
// the gate/filter and the hooks themselves need. The server resolves matching
// `agent_response` hooks and dispatches each with the EXISTING
// `hook.check_request` / `hook.check_result` pair (same wire shape as
// `user_message`, just addressed by `checkId` instead of a surface's
// `requestId`), then reports the aggregate back as ONE
// `hook.agent_response_outcome` — the host decides what a block / advise /
// failure actually DOES to the chat (resubmit, defer, notice); the server
// only matches and dispatches, exactly as it does for `user_message`.

export const HookAgentResponseCheckRequestEvent = z
  .object({
    type: z.literal('hook.agent_response_check_request'),
    ...hostIdField,
    chatId: z.string().min(1),
    /** Correlates the eventual `hook.agent_response_outcome`. */
    checkId: z.string().min(1),
    folder: z.string().min(1),
    specialThread: z.boolean(),
    /** The agent's full final reply for this turn. */
    reply: z.string(),
    /** Deterministic tally of the turn's tool calls, e.g. "Ran 2 commands, read 1 file". */
    toolCallsSummary: z.string(),
  })
  .strict();
export type HookAgentResponseCheckRequestEvent = z.infer<typeof HookAgentResponseCheckRequestEvent>;

export const HookAgentResponseOutcomeEvent = z
  .object({
    type: z.literal('hook.agent_response_outcome'),
    ...hostIdField,
    chatId: z.string().min(1),
    checkId: z.string().min(1),
    /** Every matching hook's own result — the host sorts out what each means. */
    results: z.array(HookRunResult),
  })
  .strict();
export type HookAgentResponseOutcomeEvent = z.infer<typeof HookAgentResponseOutcomeEvent>;

export const PatchVoiceNoteTranscribeRequestEvent = z
  .object({
    type: z.literal('patch.voice_note.transcribe_request'),
    requestId: z.string().min(1),
    /** The uploading surface (for logging/context). */
    surfaceKind: VoiceAppSurfaceKind,
    /** The uploading device, whose own dictation engine (`deviceDictation`) the clip runs on. */
    surfaceId: z.string().min(1).optional(),
    /** Container format of the uploaded clip. Mobile records m4a. */
    format: z.enum(['m4a', 'wav']),
    /** The clip bytes, base64-encoded (JSON codec has no binary frame). */
    audioBase64: z.string().min(1),
    /**
     * `whisper`: transcribe with the host's Whisper whatever the dictation
     * engine is — the phone's tidy-up pass over one finished phrase (spec/07 §
     * Dictation engines). Absent: the configured dictation engine.
     */
    engine: z.literal('whisper').optional(),
  })
  .strict();
export type PatchVoiceNoteTranscribeRequestEvent = z.infer<
  typeof PatchVoiceNoteTranscribeRequestEvent
>;

export const PatchVoiceNoteTranscribeResponseEvent = z
  .object({
    type: z.literal('patch.voice_note.transcribe_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** The final transcript (present when `ok`). */
    transcript: z.string().optional(),
    error: z
      .object({
        /**
         * `voice_key_missing`: dictation is configured onto a hosted backend
         * whose key this host lacks; `message` is `voiceKeyMissingMessage`.
         */
        code: z.enum([
          'unsupported_format',
          'transcription_failed',
          'voice_key_missing',
          'internal',
        ]),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchVoiceNoteTranscribeResponseEvent = z.infer<
  typeof PatchVoiceNoteTranscribeResponseEvent
>;

/**
 * Dictation mode's end-of-turn check (spec/07 § Dictation mode): server → host
 * with what has been said so far, at a short silence; the host answers with
 * Smart Turn's probability that the speaker has finished.
 */
export const PatchVoiceTurnCheckRequestEvent = z
  .object({
    type: z.literal('patch.voice.turn_check_request'),
    requestId: z.string().min(1),
    /** 16 kHz mono PCM16 WAV, base64 — only its last 8 s are looked at. */
    audioBase64: z.string().min(1),
  })
  .strict();
export type PatchVoiceTurnCheckRequestEvent = z.infer<typeof PatchVoiceTurnCheckRequestEvent>;

export const PatchVoiceTurnCheckResponseEvent = z
  .object({
    type: z.literal('patch.voice.turn_check_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** In [0, 1], present when `ok`. */
    probability: z.number().min(0).max(1).optional(),
    error: z
      .object({
        code: z.enum(['unsupported_format', 'model_unavailable', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchVoiceTurnCheckResponseEvent = z.infer<typeof PatchVoiceTurnCheckResponseEvent>;

/**
 * A direct call's cloud speech (spec/07 § Direct calls): the device has no key,
 * so the chat's host reads an utterance or speaks a piece of the reply for it.
 * Server → host, routed by `chatId` to the chat's own host; the host answers
 * with the result or names the engine that failed — never another engine.
 */
export const PatchVoiceDirectTranscribeRequestEvent = z
  .object({
    type: z.literal('patch.voice.direct_transcribe_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    engine: z.enum(CLOUD_STT_ENGINES),
    model: z.string().min(1).optional(),
    /** 16 kHz mono PCM16 WAV, base64. */
    audioBase64: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectTranscribeRequestEvent = z.infer<
  typeof PatchVoiceDirectTranscribeRequestEvent
>;

const DirectSpeechError = z
  .object({
    code: z.enum(['key_missing', 'engine_failed', 'internal']),
    /** A few plain words, without the engine's name; the provider's own answer stays in the host's log. */
    message: z.string(),
    /** The provider said when asking again is worth it (a rate limit). */
    retryAfterMs: z.number().int().nonnegative().optional(),
  })
  .strict();

export const PatchVoiceDirectTranscribeResponseEvent = z
  .object({
    type: z.literal('patch.voice.direct_transcribe_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    transcript: z.string().optional(),
    /** What the request cost, in US dollars, present when `ok`; `null` = this engine and model have no price (spec/07 § Call cost). */
    costUsd: z.number().nonnegative().nullable().optional(),
    error: DirectSpeechError.optional(),
  })
  .strict();
export type PatchVoiceDirectTranscribeResponseEvent = z.infer<
  typeof PatchVoiceDirectTranscribeResponseEvent
>;

export const PatchVoiceDirectSpeakRequestEvent = z
  .object({
    type: z.literal('patch.voice.direct_speak_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    engine: z.enum(CLOUD_TTS_ENGINES),
    model: z.string().min(1),
    voice: z.string().min(1),
    sound: DirectTtsSound,
    text: z.string().min(1).max(5000),
    /**
     * Answer with `patch.voice.direct_speak_chunk` frames as the engine's audio
     * arrives, then a `direct_speak_response` with no `pcmBase64` (spec/07 §
     * Direct calls). Absent: the host answers with the whole clip in the response.
     */
    stream: z.boolean().optional(),
  })
  .strict();
export type PatchVoiceDirectSpeakRequestEvent = z.infer<typeof PatchVoiceDirectSpeakRequestEvent>;

export const PatchVoiceDirectSpeakResponseEvent = z
  .object({
    type: z.literal('patch.voice.direct_speak_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** 24 kHz mono PCM16, base64, present when `ok`. */
    pcmBase64: z.string().optional(),
    /** What the request cost, in US dollars, present when `ok`; `null` = this engine and model have no price (spec/07 § Call cost). */
    costUsd: z.number().nonnegative().nullable().optional(),
    error: DirectSpeechError.optional(),
  })
  .strict();
export type PatchVoiceDirectSpeakResponseEvent = z.infer<typeof PatchVoiceDirectSpeakResponseEvent>;

/**
 * One piece of a streamed direct-call reply's audio (spec/07 § Direct calls).
 * Host → server, in `seq` order from 0, answering a speak request that set
 * `stream`; the stream ends with that request's `direct_speak_response`.
 */
export const PatchVoiceDirectSpeakChunkEvent = z
  .object({
    type: z.literal('patch.voice.direct_speak_chunk'),
    requestId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** 24 kHz mono PCM16, base64, a whole number of samples. */
    pcmBase64: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectSpeakChunkEvent = z.infer<typeof PatchVoiceDirectSpeakChunkEvent>;

/**
 * The device stopped listening to a streamed speak request (barge-in, hang-up):
 * the host stops the engine. Server → host, routed by `chatId`.
 */
export const PatchVoiceDirectSpeakCancelEvent = z
  .object({
    type: z.literal('patch.voice.direct_speak_cancel'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectSpeakCancelEvent = z.infer<typeof PatchVoiceDirectSpeakCancelEvent>;

/**
 * A direct call's Deepgram Flux stream (spec/07 § Direct calls): the device has no
 * key, so the chat's host holds the stream to Flux open for it. `open` starts it,
 * `audio` feeds it the microphone in `seq` order, `close` ends it (server → host,
 * routed by `chatId`); the host answers with `flux_event`s and a last `flux_closed`.
 */
export const PatchVoiceDirectFluxOpenEvent = z
  .object({
    type: z.literal('patch.voice.direct_flux_open'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    model: z.string().min(1),
    eotThreshold: z.number().min(FLUX_EOT_THRESHOLD_MIN).max(FLUX_EOT_THRESHOLD_MAX),
    eagerEotThreshold: z
      .number()
      .min(FLUX_EAGER_EOT_THRESHOLD_MIN)
      .max(FLUX_EAGER_EOT_THRESHOLD_MAX)
      .optional(),
    eotTimeoutMs: z.number().int().min(FLUX_EOT_TIMEOUT_MS_MIN).max(FLUX_EOT_TIMEOUT_MS_MAX),
  })
  .strict();
export type PatchVoiceDirectFluxOpenEvent = z.infer<typeof PatchVoiceDirectFluxOpenEvent>;

export const PatchVoiceDirectFluxAudioEvent = z
  .object({
    type: z.literal('patch.voice.direct_flux_audio'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** 16 kHz mono PCM16, base64, a whole number of samples. */
    pcmBase64: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectFluxAudioEvent = z.infer<typeof PatchVoiceDirectFluxAudioEvent>;

export const PatchVoiceDirectFluxCloseEvent = z
  .object({
    type: z.literal('patch.voice.direct_flux_close'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectFluxCloseEvent = z.infer<typeof PatchVoiceDirectFluxCloseEvent>;

const FluxTurnKind = z.enum(['start', 'update', 'eager', 'resumed', 'end']);

/** Host → server: what Flux said (or that the stream is ready / still alive), in order. */
export const PatchVoiceDirectFluxEventEvent = z
  .object({
    type: z.literal('patch.voice.direct_flux_event'),
    requestId: z.string().min(1),
    event: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('ready') }).strict(),
      z.object({ kind: z.literal('ping') }).strict(),
      z
        .object({
          kind: FluxTurnKind,
          turnIndex: z.number().int().nonnegative(),
          transcript: z.string(),
          windowEnd: z.number().nonnegative(),
          firstWordStart: z.number().nonnegative().optional(),
          lastWordEnd: z.number().nonnegative().optional(),
          confidence: z.number().optional(),
          trigger: z.string().optional(),
          costUsd: z.number().nonnegative().nullable().optional(),
        })
        .strict(),
    ]),
  })
  .strict();
export type PatchVoiceDirectFluxEventEvent = z.infer<typeof PatchVoiceDirectFluxEventEvent>;

/** Host → server: the stream is over. `ok` false names why (key, credit, connection); the device shows it. */
export const PatchVoiceDirectFluxClosedEvent = z
  .object({
    type: z.literal('patch.voice.direct_flux_closed'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** Seconds of audio the stream carried, and what Deepgram bills for them. */
    audioSeconds: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative().nullable().optional(),
    error: DirectSpeechError.optional(),
    /** Whether opening the stream again can help (a dropped connection) or not (no key, no credit). */
    retryable: z.boolean().optional(),
  })
  .strict();
export type PatchVoiceDirectFluxClosedEvent = z.infer<typeof PatchVoiceDirectFluxClosedEvent>;

/**
 * A direct call has ended (spec/07 § Call cost). Server → host, routed by
 * `chatId`; `callId` is the server's. The device counted what its cloud engines
 * were sent — each utterance's seconds, the characters spoken — and the host
 * prices it, keeps it on its ledger and writes the call's one line into the
 * chat. Sent for every direct call, on-device engines too (their counts are
 * zero): every call leaves its line.
 */
export const DirectCallUsage = z
  .object({
    stt: z
      .object({
        engine: DirectSttEngine,
        model: z.string().min(1),
        /** Seconds of audio in each utterance sent to a cloud engine, in order. */
        utteranceSeconds: z.array(z.number().nonnegative()).max(20_000),
      })
      .strict(),
    tts: z
      .object({
        engine: DirectTtsEngine,
        model: z.string().min(1),
        /** Pieces of reply a cloud engine spoke, and their characters. */
        requests: z.number().int().nonnegative(),
        characters: z.number().int().nonnegative(),
        /**
         * Seconds of audio the pieces came back as, for an engine billed by the
         * audio (Gemini). Sent only with an engine that is.
         */
        audioSeconds: z.number().nonnegative().optional(),
      })
      .strict(),
  })
  .strict();
export type DirectCallUsage = z.infer<typeof DirectCallUsage>;

/** Server → host: a direct call opened on a device; the chat gets its `Call started` line. */
export const PatchVoiceDirectCallStartEvent = z
  .object({
    type: z.literal('patch.voice.direct_call_start'),
    chatId: z.string().min(1),
    /** The call's record (`call-model.ts`). */
    callId: z.string().min(1),
  })
  .strict();
export type PatchVoiceDirectCallStartEvent = z.infer<typeof PatchVoiceDirectCallStartEvent>;

/** Server → host: how long the stages of a direct call's turns took on the device, for the host's log. */
export const PatchVoiceDirectCallTimingEvent = z
  .object({
    type: z.literal('patch.voice.direct_call_timing'),
    chatId: z.string().min(1),
    callId: z.string().min(1).optional(),
    /** The surface kind that measured them, stamped by the server. */
    surfaceKind: z.string().min(1),
    lines: z
      .array(z.object({ at: z.number().int().nonnegative(), line: z.string().min(1).max(500) }))
      .min(1)
      .max(200),
  })
  .strict();
export type PatchVoiceDirectCallTimingEvent = z.infer<typeof PatchVoiceDirectCallTimingEvent>;

/**
 * Server → host: where a direct call's device would carry on reading (message
 * `seq` from character `offset`, the start of the sentence it is saying), sent
 * each time that changes. The call's record takes it on a move, so the device
 * the call moves to starts there (spec/07 § A call can move between devices).
 */
export const PatchVoiceDirectCallReadingEvent = z
  .object({
    type: z.literal('patch.voice.direct_call_reading'),
    /** The call's chat: the frame goes to its host. */
    chatId: z.string().min(1),
    callId: z.string().min(1),
    /** The device reporting it, stamped by the server: only the call's holder is listened to. */
    surfaceId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  })
  .strict();
export type PatchVoiceDirectCallReadingEvent = z.infer<typeof PatchVoiceDirectCallReadingEvent>;

export const PatchVoiceDirectCallEndEvent = z
  .object({
    type: z.literal('patch.voice.direct_call_end'),
    chatId: z.string().min(1),
    callId: z.string().min(1),
    surfaceKind: z.enum(['web', 'desktop', 'mobile']),
    startedAt: z.number().int().nonnegative(),
    endedAt: z.number().int().nonnegative(),
    usage: DirectCallUsage,
  })
  .strict();
export type PatchVoiceDirectCallEndEvent = z.infer<typeof PatchVoiceDirectCallEndEvent>;

// ---------------------------------------------------------------------------
// Composer attachment store (spec/14 & spec/15 § Composer — "Attachments").
//
// The server owns the HTTP upload route (`POST /api/chats/:chatId/attachment`)
// and stores its own copy for serving back to surfaces. But Claude runs on the
// HOST with the chat's folder as cwd, so it can only read files on the
// host's filesystem. The server therefore round-trips the uploaded bytes to
// the host over the host link (base64; the JSON codec has no binary frame),
// correlated by `requestId` exactly like `patch.voice_note.*` / `patch.skills.*`:
//   - `patch.attachment.store_request`  — server → host: the file to write
//     under the chat's dir so a later `chat.input` carrying the ref can be fed
//     into the turn by path.
//   - `patch.attachment.store_response` — host → server: the absolute on-disk
//     path it wrote, or a typed error (unknown chat / write failure).
// NO FALLBACK: a store failure fails the whole upload — the attachment is never
// silently dropped.

export const PatchAttachmentStoreRequestEvent = z
  .object({
    type: z.literal('patch.attachment.store_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    /** Server-minted id (ULID) — also the on-disk name prefix. */
    id: z.string().min(1),
    name: z.string().min(1),
    mimeType: z.string().min(1),
    kind: AttachmentKind,
    /** The file bytes, base64-encoded (JSON codec has no binary frame). */
    dataBase64: z.string().min(1),
  })
  .strict();
export type PatchAttachmentStoreRequestEvent = z.infer<typeof PatchAttachmentStoreRequestEvent>;

export const PatchAttachmentStoreResponseEvent = z
  .object({
    type: z.literal('patch.attachment.store_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** Absolute host-side path the file was written to (present when `ok`). */
    path: z.string().optional(),
    error: z
      .object({
        code: z.enum(['chat_not_found', 'invalid_data', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchAttachmentStoreResponseEvent = z.infer<typeof PatchAttachmentStoreResponseEvent>;

// A draft attachment removed BEFORE it was ever sent (spec/14 & spec/15 §
// Composer → Attachments) has a host-side copy (`storeAttachment` ran at
// attach time, not send time) that no turn will ever reference.
// `patch.attachment.delete_request`/`_response` frees it, correlated by
// `requestId` like the store pair. Best-effort from the server's side: the
// remove has already succeeded server-side, so a host that is offline, older
// than this event, or errors is logged rather than failing it.
export const PatchAttachmentDeleteRequestEvent = z
  .object({
    type: z.literal('patch.attachment.delete_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();
export type PatchAttachmentDeleteRequestEvent = z.infer<typeof PatchAttachmentDeleteRequestEvent>;

export const PatchAttachmentDeleteResponseEvent = z
  .object({
    type: z.literal('patch.attachment.delete_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    error: z
      .object({
        code: z.enum(['chat_not_found', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchAttachmentDeleteResponseEvent = z.infer<typeof PatchAttachmentDeleteResponseEvent>;

// ---------------------------------------------------------------------------
// Artifact publish (host → server request/response, spec/14 § Artifacts)
//
// The host owns the file (Claude runs there); the server owns the public
// origin, so the bytes travel host→server and the server replies with the
// URL it will serve them from. NO FALLBACK: the tool fails loudly when the
// link is down or the write fails — it never returns a URL that 404s.

export const PatchArtifactPublishRequestEvent = z
  .object({
    type: z.literal('patch.artifact.publish_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    /** Deterministic id derived from (chatId, source path) — republish updates. */
    artifactId: z.string().min(1),
    title: z.string().min(1),
    /** Source file (chat-folder-relative), for display + provenance. */
    path: z.string().min(1),
    /** The page source. HTML only — see spec/14 § Artifacts. Exactly one of
     * `html`/`raw` is set. */
    html: z.string().min(1).optional(),
    /** An agent published this page as its own work, so it may send to its chat by itself
     * (spec/14 § Artifacts — Page actions). Absent for a file only shown, and from older hosts. */
    vouched: z.literal(true).optional(),
    /** Non-HTML body served byte-for-byte with its own content-type — an
     * `<img>` tag needs real image bytes, not an HTML page wrapping a data
     * URI, so `view_file` on an image publishes through here instead of
     * `html`. Exactly one of `html`/`raw` is set. */
    raw: z
      .object({
        contentType: z.string().min(1),
        base64: z.string().min(1),
        /** Set for a downloadable file (a Word doc, a spreadsheet): the
         * server serves it as an attachment under this name. */
        filename: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchArtifactPublishRequestEvent = z.infer<typeof PatchArtifactPublishRequestEvent>;

/** Why the user is asked before a page sends to its chat: nobody vouched for it, it changed outside Patch, or they turned it off. */
export const PageAskWhy = z.enum(['unknown', 'changed', 'off']);
export type PageAskWhy = z.infer<typeof PageAskWhy>;

/** What the server answers a page's own send with when the user has to be asked first. */
export const PageAskFirst = z.object({
  error: z.literal('ask_first'),
  why: PageAskWhy,
  /** The version of the page this is about: allowing it allows that version only. */
  version: z.string(),
});
export type PageAskFirst = z.infer<typeof PageAskFirst>;

export const PatchArtifactPublishResponseEvent = z
  .object({
    type: z.literal('patch.artifact.publish_response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** Server-relative URL the artifact is served from (present when `ok`). */
    url: z.string().optional(),
    error: z
      .object({
        code: z.enum(['invalid_data', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchArtifactPublishResponseEvent = z.infer<typeof PatchArtifactPublishResponseEvent>;

// ---------------------------------------------------------------------------
// Pads (spec/14 § Pads) — design spaces the agent starts and keeps modifying.
//
// The agent's `patch_pad_*` tools run on the host, which holds the design's
// files; the server owns the Pad (its screens, the user's changes, the pictures).
// The host asks over this request/response pair: `create`/`update` ship a
// folder of files, `reply` answers a batch of the user's changes, `list` reads
// what exists. NO FALLBACK: every failure comes back as `ok: false` with why.
export const PadFileEntry = z
  .object({
    /** Pad-relative, forward slashes, no `..`. */
    path: z.string().min(1),
    base64: z.string(),
  })
  .strict();
export type PadFileEntry = z.infer<typeof PadFileEntry>;

export const PatchPadRequestEvent = z
  .object({
    type: z.literal('patch.pad.request'),
    requestId: z.string().min(1),
    op: z.enum(['create', 'update', 'reply', 'list', 'collect', 'capture']),
    /** The chat the agent is calling from — the owner of a created Pad. */
    chatId: z.string().min(1),
    padId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    /** The app the Pad designs for, so it files under that app. */
    app: z.string().min(1).optional(),
    device: z.enum(['desktop', 'phone']).optional(),
    /** The Pad's whole file set (create/update). */
    files: z.array(PadFileEntry).optional(),
    /** The reply text (reply). */
    text: z.string().min(1).optional(),
    /** Which surface's capture to read (capture); newest of any when absent. */
    surface: z.enum(['web', 'phone']).optional(),
  })
  .strict();
export type PatchPadRequestEvent = z.infer<typeof PatchPadRequestEvent>;

export const PatchPadResponseEvent = z
  .object({
    type: z.literal('patch.pad.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.enum(['invalid_input', 'not_found', 'internal']),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PatchPadResponseEvent = z.infer<typeof PatchPadResponseEvent>;

// ---------------------------------------------------------------------------
// Shared accounts RPC: a host asks the server for the shared accounts (the
// order and strategy every host draws from) or changes that order/strategy.
// The server owns them, so a host's own CLI and agents go through this
// link rather than needing a separate login (spec/17 § Commands).
// Consumed by the server's accounts bridge; never fanned out to surfaces.

export const PatchAccountsRequestEvent = z
  .object({
    type: z.literal('patch.accounts.request'),
    requestId: z.string().min(1),
    op: z.enum(['list', 'order', 'strategy']),
    /** order/strategy (and an optional filter for list). */
    backendId: z.enum(BACKEND_IDS).optional(),
    /** order: every account id, each once, first to last. */
    accountIds: z.array(z.string().min(1)).optional(),
    /** strategy. */
    strategy: AccountStrategy.optional(),
    /** The chat whose agent asked, as its host vouches; absent for a person at the host's command line. */
    chatId: z.string().min(1).optional(),
    ...askingFields,
  })
  .strict();
export type PatchAccountsRequestEvent = z.infer<typeof PatchAccountsRequestEvent>;

export const PatchAccountsResponseEvent = z
  .object({
    type: z.literal('patch.accounts.response'),
    requestId: z.string().min(1),
    ok: z.boolean(),
    /** The shared accounts after the call: `{ strategy, claude: [...], codex: [...] }`. */
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string(),
      })
      .strict()
      .optional(),
    ...sensitiveAnswerField,
  })
  .strict();
export type PatchAccountsResponseEvent = z.infer<typeof PatchAccountsResponseEvent>;

// ---------------------------------------------------------------------------
// Server API relay: the CLI on a host calls the server's REST API
// through the host's link instead of holding its own paired credential. The
// server answers as the account, for a short allowlist of management paths.
// Consumed by the server's API bridge; never fanned out to surfaces.

export const PatchApiRequestEvent = z
  .object({
    type: z.literal('patch.api.request'),
    requestId: z.string().min(1),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    /** Path plus query, starting `/api/`. */
    path: z.string().min(1),
    body: z.unknown().optional(),
    /** The chat whose agent asked, as its host vouches; absent for a person at the host's command line. */
    chatId: z.string().min(1).optional(),
    ...askingFields,
  })
  .strict();
export type PatchApiRequestEvent = z.infer<typeof PatchApiRequestEvent>;

export const PatchApiResponseEvent = z
  .object({
    type: z.literal('patch.api.response'),
    requestId: z.string().min(1),
    /** The HTTP status the server answered with. */
    status: z.number().int(),
    body: z.unknown().optional(),
  })
  .strict();
export type PatchApiResponseEvent = z.infer<typeof PatchApiResponseEvent>;

// ---------------------------------------------------------------------------
// Server event relay: `patch logs` on a host tails the server's event
// stream through the host's link instead of opening its own /ws with a paired
// credential. The host subscribes on the CLI's behalf; the server sends each
// matching account event back as `patch.events.event`. Consumed by the host and
// the server's events bridge; never fanned out to surfaces.

export const PatchEventsSubscribeEvent = z
  .object({
    type: z.literal('patch.events.subscribe'),
    subscriptionId: z.string().min(1),
  })
  .strict();
export type PatchEventsSubscribeEvent = z.infer<typeof PatchEventsSubscribeEvent>;

export const PatchEventsUnsubscribeEvent = z
  .object({
    type: z.literal('patch.events.unsubscribe'),
    subscriptionId: z.string().min(1),
  })
  .strict();
export type PatchEventsUnsubscribeEvent = z.infer<typeof PatchEventsUnsubscribeEvent>;

export const PatchEventsEventEvent = z
  .object({
    type: z.literal('patch.events.event'),
    subscriptionId: z.string().min(1),
    /** The relayed server event, as the surfaces saw it. */
    event: z.record(z.unknown()),
  })
  .strict();
export type PatchEventsEventEvent = z.infer<typeof PatchEventsEventEvent>;

// ---------------------------------------------------------------------------
// Notifications (host → server → channel router)

/**
 * `kind` distinguishes a plain push/desktop/speakers notification from a
 * call-style ring (group 11) or a batch check-in (spec/09 § Batch check-in).
 * `'ask'` is a `patch_ask_human` push: the agent is blocked until the user acts,
 * so it is never held back for presence the way an ordinary push is.
 * `'sign-in'` is an AI account whose sign-in expired: it has no chat, and a
 * tap opens the accounts settings.
 * `'host-health'` is a host struggling or offline: it has no chat, and a tap
 * opens the hosts settings.
 * `'signin-request'` is a new device asking to sign in: it has no chat, and a
 * tap just brings the app forward, where the approval prompt is already up.
 * `'app-update'` is a release that needs a new phone APK (spec/11 § Mobile
 * updates): server-originated and push-only, so no surface or host ever decodes
 * it from the wire; a tap on the phone installs it.
 * Default (omitted) is treated as `'message'`.
 */
// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const NotifyKind = openEnum([
  'message',
  'call',
  'batch',
  'ask',
  'sign-in',
  'app-update',
  'host-health',
  'signin-request',
  /** A `patch_report` push: `reportId` names the report a phone's tap opens (spec/09 § `patch_report`). */
  'report',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type NotifyKind = (typeof NotifyKind.options)[number];

/**
 * The `chatId` a batch check-in notify carries — there is no source chat, so
 * this reserved, never-a-real-chat id stands in (same shape as
 * `SPECIAL_THREAD_IDS` in `index.ts`, kept here to avoid an import cycle).
 * A surface reads `kind === 'batch'` to know to open the batch view instead
 * of resolving this as a chat.
 */
export const BATCH_NOTIFY_CHAT_ID = 'batch_ready';

/**
 * Notification actions (spec/09 § Notification actions). What a push/desktop
 * toast can be acted on without opening the chat — absent means the plain
 * baseline: a Reply text box and nothing else. `actionsKind` names which
 * other controls join it:
 *
 * - `'permission'` — an ordinary tool approval. `requestId` is required; the
 *   surface renders Approve/Deny instead of Reply.
 * - `'question'` — an `AskUserQuestion` permission request. `requestId` and
 *   `questionText` are required (the answer is keyed on the question text,
 *   spec/03 § Answering with content). `options` (≤3) renders as buttons in
 *   place of Reply; its absence (a multi-question batch, >3 options, or a
 *   multi-select question — none of which a button grid can answer) means
 *   the surface falls back to Reply, whose typed text becomes the answer.
 * - `'message'` — a plain chat notification or a `patch_notify` call.
 *   `quickReplies` (≤2) renders as extra buttons alongside Reply, each
 *   sending its own text as the user's reply when tapped.
 */
export const NotifyActionsKind = z.enum(['permission', 'question', 'message']);
export type NotifyActionsKind = z.infer<typeof NotifyActionsKind>;

export const NotifyActions = z
  .object({
    kind: NotifyActionsKind,
    /** Required for 'permission' and 'question'. */
    requestId: z.string().min(1).optional(),
    /** Required for 'question' — the key the answer is returned under. */
    questionText: z.string().min(1).optional(),
    /** 'question' only, ≤3 — Android's/iOS's practical action-button limit. */
    options: z.array(z.string().min(1)).max(3).optional(),
    /** 'message' only, ≤2 (spec/06 § `patch_notify`). */
    quickReplies: z.array(z.string().min(1)).max(2).optional(),
    /**
     * `quickReplies` when a restricted chat or turn wrote them (spec/08 § Outside content): a tap sends its text
     * `restricted`. Under a name of their own, so that an app from before it offers none of them rather than
     * sending one as the person's own message.
     */
    restrictedReplies: z.array(z.string().min(1)).max(2).optional(),
  })
  .strict();
export type NotifyActions = z.infer<typeof NotifyActions>;

/** What a chat that needs the user asks first (`GET /api/chats/asks`). `notice` goes back with an answer to it. */
export interface WaitingAsk {
  chatId: string;
  line: string;
  notice: string;
  actions?: NotifyActions;
}

export const NotifyEvent = z
  .object({
    type: z.literal('notify'),
    chatId: z.string().min(1),
    /**
     * Where it went. Absent means the agent did not pick and the server routes
     * it — every computer, and the phones too when the user is away from their
     * computer. Whether the user is away is a fact only the server knows.
     */
    channel: NotifyChannel.optional(),
    message: z.string(),
    priority: NotifyPriority.optional(),
    // Only meaningful for channel='speakers' per spec/09.
    deviceId: z.string().min(1).optional(),
    /** Defaults to 'message' when omitted. 'call' = part of a patch_call ring. */
    kind: NotifyKind.optional(),
    /** When kind='call', the active callId so surfaces can correlate. */
    callId: z.string().min(1).optional(),
    /** A call push: the calling chat's name, which the phone's incoming call shows (spec/15 § Incoming call). */
    callerName: z.string().min(1).optional(),
    /**
     * When kind='call': the phone answers it on its own in hands-free instead
     * of ringing (Answer automatically in hands-free, spec/07 § Agent-initiated
     * voice). Carried into the push's data so a phone woken by it answers too.
     */
    autoAnswer: z.boolean().optional(),
    /**
     * External-app URI (custom scheme or https) a `push` tap should open
     * instead of the source chat — only acted on by channel='push' per
     * spec/09 § `### push`. Carried through on every channel so the chat
     * transcript's tool-call record can render the same link.
     */
    deepLink: z.string().min(1).max(2048).optional(),
    /**
     * Notification actions (spec/09 § Notification actions). Absent means the
     * baseline Reply-only case.
     */
    actions: NotifyActions.optional(),
    /**
     * A short line read aloud automatically alongside an `urgent` notification
     * (spec/09 § Reaching the user). Ignored at any other priority.
     */
    spoken: z.string().min(1).optional(),
    /**
     * Server-internal: this notification is about something that needs the
     * user (a permission prompt, a question, a failure). The router reads it
     * for a device on the `urgent` level and strips it before any surface sees it.
     */
    needsYou: z.boolean().optional(),
    /** `kind: 'host-health'`: the host the notification is about; a tap opens it in Settings → Hosts. */
    hostId: z.string().min(1).optional(),
    /** `kind: 'report'`: the report a phone's tap opens (spec/09 § `patch_report`). */
    reportId: z.string().min(1).optional(),
    /** `kind: 'ask'`: the decision card a tap opens in the chat (spec/09 § `patch_decide`). */
    cardId: z.string().min(1).optional(),
  })
  .strict();
export type NotifyEvent = z.infer<typeof NotifyEvent>;

// ---------------------------------------------------------------------------
// patch.call — host → server → fanout to phone+desktop, first-accept-wins.

/**
 * Daemon-emitted: an agent in `chatId` invoked patch_call. Server fans out as
 * concurrent push (urgent) + desktop notify and starts a 30s timeout.
 */
export const PatchCallEvent = z
  .object({
    type: z.literal('patch.call'),
    /** The chat the user will be voice-connected to on accept. */
    chatId: z.string().min(1),
    /** Optional reason text — pre-call message; falls through as the push body on timeout. */
    message: z.string().optional(),
    /**
     * Speak it or nothing (spec/06 § The feed): spoken under `auto-notify`, and
     * under `notify` not placed at all rather than ringing — a feed line is not
     * worth a ring. Absent reads as an ordinary call.
     */
    speakOnly: z.boolean().optional(),
  })
  .strict();
export type PatchCallEvent = z.infer<typeof PatchCallEvent>;

// ---------------------------------------------------------------------------
// voice.result — host → server: an answer a call still owed lands after hang-up.

/**
 * Daemon-emitted: a hand-off or a message to another chat that a voice call
 * passed on has its answer, and the call has ended. The server reaches the user
 * (spec/09 § Reaching the user): spoken on the voice device the call was on,
 * else spoken or notified by the account's reach setting. Never left only in
 * the chat.
 */
export const VoiceResultEvent = z
  .object({
    type: z.literal('voice.result'),
    /** The chat the answer is about: a notification opens it. */
    chatId: z.string().min(1),
    /** What to say or show: the answer, in plain words. */
    message: z.string().min(1),
    /** The voice device the call was on, when it was on one: the answer is spoken there. */
    deviceId: z.string().min(1).optional(),
  })
  .strict();
export type VoiceResultEvent = z.infer<typeof VoiceResultEvent>;

// ---------------------------------------------------------------------------
// phone.control — host → server → every connected phone (experimental).

/** What a chat can ask the linked phone to do: press a media key. */
export const PhoneMediaCommand = z
  .object({
    kind: z.literal('media'),
    action: z.enum(['play', 'pause', 'toggle', 'next', 'previous', 'stop']),
  })
  .strict();

/**
 * The command as it travels. `podcast` and `install` are what older hosts still
 * send: they stay readable so such a host keeps its link, and the server
 * refuses them.
 */
export const PhoneCommand = z.discriminatedUnion('kind', [
  PhoneMediaCommand,
  z.object({ kind: z.literal('podcast'), url: z.string().url().max(2048) }).strict(),
  z
    .object({
      kind: z.literal('install'),
      apkUrl: z.string().url().max(2048),
      label: z.string().min(1).max(80),
    })
    .strict(),
]);
export type PhoneCommand = z.infer<typeof PhoneCommand>;

/**
 * Daemon-emitted: an agent in `chatId` called patch_phone. The server relays it
 * to every connected mobile surface; there is no delivery confirmation.
 */
export const PhoneControlEvent = z
  .object({
    type: z.literal('phone.control'),
    chatId: z.string().min(1),
    command: PhoneCommand,
  })
  .strict();
export type PhoneControlEvent = z.infer<typeof PhoneControlEvent>;

/** Server → the chat's host: a call is ringing; the host puts it on record. */
export const ChatCallRequestEvent = z
  .object({
    type: z.literal('chat.call_request'),
    callId: z.string().min(1),
    chatId: z.string().min(1),
    message: z.string().optional(),
    /**
     * Answer this on its own in hands-free rather than ringing (spec/07 §
     * Agent-initiated voice). Only sent to the phone, and only while the user
     * is away from a computer. Absent: ring.
     */
    autoAnswer: z.boolean().optional(),
  })
  .strict();
export type ChatCallRequestEvent = z.infer<typeof ChatCallRequestEvent>;

/**
 * Server → ringer surfaces: speak this aloud, don't ring (spec/09 § Reaching
 * the user, under `auto-notify`). The surface opens a short session that holds
 * no microphone, takes transient audio focus so a podcast pauses, plays the
 * synthesised message, and releases. Nothing is accepted and nothing is
 * answered — there is no response event for this.
 */
export const ChatSpeakEvent = z
  .object({
    type: z.literal('chat.speak'),
    callId: z.string().min(1),
    chatId: z.string().min(1),
    message: z.string().min(1),
  })
  .strict();
export type ChatSpeakEvent = z.infer<typeof ChatSpeakEvent>;

/**
 * Server → one surface: upload your developer log from `sinceMs` on (spec/21 §
 * Developer logging) to `POST /api/devices/log-upload/:requestId`. Only sent
 * while `developerLogging` is on. A surface that does not know this event
 * stays silent and the request times out, which the asker is told.
 */
export const DeviceLogRequestEvent = z
  .object({
    type: z.literal('device.log_request'),
    requestId: z.string().min(1),
    sinceMs: z.number().int().nonnegative(),
  })
  .strict();
export type DeviceLogRequestEvent = z.infer<typeof DeviceLogRequestEvent>;

// ---------------------------------------------------------------------------
// DEV/TEST diagnostic events (server → host). Mounted ONLY off-production
// behind the dev-diag gate; a production host never receives these because
// the server never emits them. They let the G5 voice e2e checks drive paths
// that the mock STT/TTS stack + auto-approve SDK can't otherwise produce.

/**
 * Server → host: synthesise a `chat.permission_request` for `chatId` so the
 * mid-voice permission banner (tap + spoken yes/no) is exercisable against the
 * dev stack, where tools are auto-approved and a real prompt never surfaces
 * (spec/07 ## Permission prompts during voice). Handled by
 * `Daemon.permissions.inject`.
 */
export const PatchDiagInjectPermissionEvent = z
  .object({
    type: z.literal('patch.diag.inject_permission'),
    chatId: z.string().min(1),
    tool: z.string().min(1),
    description: z.string().min(1),
  })
  .strict();
export type PatchDiagInjectPermissionEvent = z.infer<typeof PatchDiagInjectPermissionEvent>;

/**
 * Server → host: inject a transcribed utterance straight into the open voice
 * session for `surfaceId`, exactly as the host's Whisper path would on
 * end-of-utterance. Routes to the session's CURRENT focus chat (proving
 * focus-follow re-routing), drives a real SDK turn whose reply streams back as
 * Kokoro TTS (so barge-in has audio to interrupt), and — when the focused chat
 * is `awaiting-permission` — is parsed as a spoken yes/no permission answer.
 * Handled via `AudioServerHandle.injectUtterance`.
 */
export const PatchDiagVoiceInjectEvent = z
  .object({
    type: z.literal('patch.diag.voice_inject'),
    surfaceId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();
export type PatchDiagVoiceInjectEvent = z.infer<typeof PatchDiagVoiceInjectEvent>;

// ---------------------------------------------------------------------------
// Control events

export const HelloEvent = z
  .object({
    type: z.literal('hello'),
    clientType: ClientType,
    clientVersion: z.string().min(1),
    /**
     * Short git sha + build instant of the connecting client, recorded into
     * presence so `GET /api/version` can report what every device is ACTUALLY
     * running — the phone included — rather than only what the box has
     * published. Absent means the client did not check in (a test client), not
     * "assume it's current".
     */
    clientGitSha: z.string().min(1).optional(),
    clientBuiltAt: z.string().min(1).optional(),
    /**
     * The installed app's own version (the APK's, the desktop shell's), which an
     * over-the-air update of `clientVersion` never changes. Absent on a client
     * with no native shell (a browser) or one built before it was reported.
     */
    clientNativeVersion: z.string().min(1).optional(),
    // EdDSA-JWT bearer (or, during pairing, omitted — see auth events below).
    // Pairing handshakes use a separate `pairing.nonce` flow before having a JWT.
    auth: z.string().min(1).optional(),
    /**
     * The wire protocol the sender speaks (`WIRE_PROTOCOL_VERSION`), checked
     * against `MIN_HOST_PROTOCOL` for a host and `MIN_SURFACE_PROTOCOL` for a
     * surface.
     */
    protocol: z.number().int().positive(),
    /**
     * Names the host's outbox file (spec/01 § Host outbox). Positions are only
     * comparable within one epoch: a host whose outbox was recreated starts again
     * at 0, and the server then forgets how far it had acknowledged. Only a host
     * sends it.
     */
    outboxEpoch: z.string().min(1).max(64).optional(),
    /**
     * A host's proof that `auth` is its own: its signature, with the key it registered, over
     * `renewalProofMessage(auth, at)` (spec/10 § Renewal). Only a host sends it.
     */
    hostProof: z
      .object({ at: z.number().int(), signature: z.string().min(1) })
      .strict()
      .optional(),
    /**
     * Who this surface is, stated on every connect (spec/10 § Surface linking):
     * the device's fixed id and its own name ("Fairphone 4", the computer's
     * name, "Chrome on Mac"). The server updates the surface's record in place
     * and merges any other surface holding the same id. Every surface that is
     * not a host or a piece of hardware sends both.
     */
    deviceId: z.string().min(1).max(128).optional(),
    deviceName: z.string().min(1).max(80).optional(),
  })
  .strict();
export type HelloEvent = z.infer<typeof HelloEvent>;

export const AckEvent = z
  .object({
    type: z.literal('ack'),
    // Per-chat ack: server tells host "I have everything up to seq for chatId."
    chatId: z.string().min(1).optional(),
    seq: z.number().int().nonnegative(),
  })
  .strict();
export type AckEvent = z.infer<typeof AckEvent>;

/** One chat a device follows in the account feed (spec/03 § Account feed). */
export const FeedFollow = z
  .object({
    chatId: z.string().min(1),
    /** The highest `seq` the device holds for the chat; -1 when it holds none. */
    after: z.number().int().gte(-1),
    branchId: z.string().min(1).optional(),
  })
  .strict();
export type FeedFollow = z.infer<typeof FeedFollow>;

/**
 * The `requestId` of the `chat.history` the server sends for a followed chat
 * the device holds nothing of (`after: -1`): the chat's last screen, with
 * `more` running backwards as for a request that names neither direction. A
 * followed chat the device holds part of is caught up forwards under
 * `FEED_CATCH_UP_REQUEST_ID` (spec/03 § Account feed).
 */
export const FEED_LAST_SCREEN_REQUEST_ID = 'feed.last';
export const FEED_CATCH_UP_REQUEST_ID = 'feed';

/**
 * Surface -> server: a page of a chat's record (spec/03 § Chat history). Only
 * the server answers. At most one of `after` and `before`; neither asks for
 * the chat's last `limit` entries. Sent only to a server whose `auth.ok`
 * carried `accountFeed: true`.
 */
export const ChatHistoryRequestEvent = z
  .object({
    type: z.literal('chat.history_request'),
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    after: z.number().int().gte(-1).optional(),
    before: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();
export type ChatHistoryRequestEvent = z.infer<typeof ChatHistoryRequestEvent>;

/** Server -> surface: the page asked for (spec/03 § Chat history). */
export const ChatHistoryEvent = z
  .object({
    type: z.literal('chat.history'),
    /** The request answered; `feed` for entries the account feed sent unasked. */
    requestId: z.string().min(1),
    chatId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    /** In seq order; each is a frame in its own right. */
    entries: z.array(z.object({ type: z.string().min(1) }).passthrough()),
    /** Entries remain in the direction asked. */
    more: z.boolean(),
    /** The chat's latest `seq` on the server; -1 when it holds none. */
    through: z.number().int().gte(-1),
    /** Every question still unresolved on the chat, whatever range was asked. */
    pending: z.array(z.object({ type: z.string().min(1) }).passthrough()),
    /**
     * The id of every request the chat's host holds open, on any branch. Absent while the server cannot say (the
     * host is away, or has not reported since the server started) and from an older server.
     */
    open: z.array(z.string().min(1)).optional(),
    /** The chat's waiting messages. */
    queued: z.array(z.object({ type: z.string().min(1) }).passthrough()),
    /**
     * Turns a person ended (stopped, or interrupted by their next message) whose
     * end falls within this page: each is drawn after the entry at `seq`. The latest
     * end is also in `chatStatus.lastEnd`.
     */
    turnEnds: z
      .array(
        z
          .object({
            turnId: z.string().min(1),
            cause: z.enum(['stopped', 'interrupted']),
            stoppedBy: StoppedBy.optional(),
            seq: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type ChatHistoryEvent = z.infer<typeof ChatHistoryEvent>;

/**
 * Surface -> server, after `hello` on every connect (spec/03 § Account feed).
 * `after` is the last `feedPos` the device holds, absent when it holds none.
 */
export const FeedResumeEvent = z
  .object({
    type: z.literal('feed.resume'),
    after: z.number().int().nonnegative().optional(),
    follow: z.array(FeedFollow),
  })
  .strict();
export type FeedResumeEvent = z.infer<typeof FeedResumeEvent>;

/** Surface -> server: replaces the device's followed chats. */
export const FeedFollowEvent = z
  .object({ type: z.literal('feed.follow'), follow: z.array(FeedFollow) })
  .strict();
export type FeedFollowEvent = z.infer<typeof FeedFollowEvent>;

/**
 * Server -> surface: the device's `after` is not one this feed can continue
 * from (it holds none, or the server's feed is behind it). Reload the chat
 * index, then continue from `feedPos`.
 */
export const FeedResetEvent = z
  .object({ type: z.literal('feed.reset'), feedPos: z.number().int().nonnegative() })
  .strict();
export type FeedResetEvent = z.infer<typeof FeedResetEvent>;

/**
 * Chunk ceiling, in serialised bytes, for one frame carrying many record entries
 * (`host.record_import`).
 */
export const RECORD_FRAME_BYTES = 512 * 1024;

// ---------------------------------------------------------------------------
// Auth events (per spec/10-auth.md)
//
// Wire only owns the *event shapes*. Crypto + business logic land in group 3
// task B. The QR-pairing flow uses these three events end-to-end:
//
//   1. New (unlinked) surface displays QR carrying a pairing nonce; the
//      server emits `pairing.nonce` over the surface's WS to confirm the
//      nonce was registered.
//   2. An already-linked surface, after scanning + approving, emits
//      `pairing.signed_credential` to the server which relays to the new
//      surface; the new surface persists the credential locally.
//   3. Revocation: server emits `auth.revoked` to the affected client just
//      before tearing down the WS.

export const PairingNonceEvent = z
  .object({
    type: z.literal('pairing.nonce'),
    nonce: z.string().min(1),
    // Public key of the *new* surface that wants to be linked. The signing
    // surface uses this to address the credential.
    surfacePublicKey: z.string().min(1),
    expiresAt: z.number().int(),
  })
  .strict();
export type PairingNonceEvent = z.infer<typeof PairingNonceEvent>;

export const PairingSignedCredentialEvent = z
  .object({
    type: z.literal('pairing.signed_credential'),
    nonce: z.string().min(1),
    // Target (new) surface the credential is for. Server relays only to
    // the WS waiting on this nonce.
    surfacePublicKey: z.string().min(1),
    // EdDSA-JWT credential signed by the master key.
    credential: z.string().min(1),
  })
  .strict();
export type PairingSignedCredentialEvent = z.infer<typeof PairingSignedCredentialEvent>;

export const AuthRevokedEvent = z
  .object({
    type: z.literal('auth.revoked'),
    reason: z.string(),
  })
  .strict();
export type AuthRevokedEvent = z.infer<typeof AuthRevokedEvent>;

// `auth.expired` — the surface's credential was signed by the master key and is
// otherwise valid, but its `exp` is in the past. Unlike `auth.revoked` (a
// destructive "wipe credential + re-pair" signal), this is transient: the
// surface should refresh / re-mint rather than discard its pairing. The server
// still closes the WS (4401) after emitting it.
export const AuthExpiredEvent = z
  .object({
    type: z.literal('auth.expired'),
    reason: z.string(),
    /** The protocol the server speaks. */
    protocol: z.number().int().positive(),
  })
  .strict();
export type AuthExpiredEvent = z.infer<typeof AuthExpiredEvent>;

/**
 * Server -> surface, before `auth.ok`: prove you hold the device key your credential is bound to
 * (spec/10 § Proof of the device key). Sent to a person's app from `DEVICE_PROOF_PROTOCOL` on.
 */
export const AuthChallengeEvent = z
  .object({
    type: z.literal('auth.challenge'),
    /** Random, and good for this socket alone. */
    challenge: z.string().min(1),
  })
  .strict();
export type AuthChallengeEvent = z.infer<typeof AuthChallengeEvent>;

/** Surface -> server: the answer to `auth.challenge`. */
export const AuthProofEvent = z
  .object({
    type: z.literal('auth.proof'),
    /** Ed25519 signature of `connectionProofMessage`, base64url; absent when the app has no key to sign with. */
    signature: z.string().min(1).optional(),
  })
  .strict();
export type AuthProofEvent = z.infer<typeof AuthProofEvent>;

/**
 * One registered host as the server knows it at greeting time: its presence,
 * plus the server's CACHED last `host.host` / `host.account` reports.
 *
 * `host` and `accounts` are null/empty for a host that has never connected
 * since the server started — the server caches what a host told it, and has
 * nothing to say about a host that has not spoken. A surface renders such a
 * host as offline-and-unknown rather than inventing a description for it.
 */
export const AuthOkHost = z
  .object({
    ...hostIdField,
    online: z.boolean(),
    /** ms-epoch of the last time this host's link was seen; null if never. */
    lastSeenAt: z.number().int().nullable(),
    /** The cached `host.host` payload, minus its envelope. */
    host: HostInfoEvent.omit({ type: true }).nullable(),
    /** The name the registry holds for this host, for hosts that have not reported one since the server started. */
    registeredName: z.string().nullable().optional(),
    /** The cached per-backend `host.account` payloads, minus their envelopes. */
    accounts: z.array(HostAccountEvent.omit({ type: true })),
  })
  .strict();
export type AuthOkHost = z.infer<typeof AuthOkHost>;

export const AuthOkEvent = z
  .object({
    type: z.literal('auth.ok'),
    accountId: z.string().min(1),
    surfaceId: z.string().min(1),
    /**
     * EVERY registered host, not just the connected ones. A surface must be
     * able to render the full Hosts list — including the hosts that are
     * asleep — from the greeting alone, without a second round trip and
     * without waiting for a `host.online` that may never come.
     */
    hosts: z.array(AuthOkHost),
    /**
     * The content hash of the web bundle this server is serving (e.g.
     * `assets/index-<hash>.js`), so a surface can live-reload when a deploy
     * changed it (spec/14 § Live updates). Absent when no SPA is mounted.
     */
    webBundleHash: z.string().optional(),
    /**
     * The wire protocol the server speaks. A host that finds it below
     * `MIN_SERVER_PROTOCOL` says the server must be updated and drops the link.
     */
    protocol: z.number().int().positive(),
    /** The server's build version (`1.1.2890`), for saying which side is behind. */
    serverVersion: z.string().min(1).optional(),
    /** Sent to a host by a server that moves and acts on calls (`patch.call_switch`, `patch.call_action`). */
    callMoves: z.boolean().optional(),
    /** A fresh credential for a host that proved the one it showed is its own; it uses this one from now on. */
    hostCredential: z.string().min(1).optional(),
    /**
     * Sent to a surface by a server that answers `chat.history_request` and runs
     * the account feed (`feed.resume`, spec/03 § Account feed). Every current
     * server sends it; surfaces read history only this way, so a surface told
     * nothing says the server is too old to show history.
     */
    accountFeed: z.literal(true).optional(),
    /** Sent to a surface by a server that takes a change as `change` and answers `change.result`. A surface told nothing sends bare frames. */
    changes: z.literal(true).optional(),
    /** Sent to a surface by a server that reads `at` and `sentAt` on a draft write and orders edits by them. A surface told nothing sends draft writes without them, since an older server refuses a frame carrying fields it does not know. */
    draftEditTimes: z.literal(true).optional(),
    /** A move of this server that is under way or just finished (spec/11 § Moving the server); absent when none is. */
    serverMove: ServerMoveRecord.optional(),
  })
  .strict();
export type AuthOkEvent = z.infer<typeof AuthOkEvent>;

/**
 * Every surface-originated frame that names a host (spec/03 § Host events).
 *
 * The contract's rule is "every host-scoped control a surface changes has a
 * surface-originated frame carrying `hostId`, no exceptions" — this is that
 * list, made enumerable so the server can gate the whole set at one ingress
 * instead of one `if` per route. A new host-addressed surface frame that is not
 * added here is ungated, which is the failure this list exists to prevent.
 *
 * Ordered as the spec table is: spawn, the host.* control set, then the
 * per-host RPCs.
 */
export const HOST_ADDRESSED_SURFACE_EVENTS = [
  'chat.spawn_request',
  'patch.spawn',
  'host.rename',
  'host.settings',
  'host.component_install',
  'host.backend_install',
  'host.component_remove',
  'host.update',
  'host.folder_add',
  'host.folder_remove',
  'host.trusted_folder_add',
  'host.trusted_folder_remove',
  'host.claude_mcp_save',
  'host.claude_mcp_remove',
  'host.backend_add_account',
  'host.backend_usage_refresh',
  'host.voice_catalog_refresh',
  'patch.models.request',
  'patch.backends.request',
  'patch.recurrence.translate.request',
  'patch.terminal.open',
  'patch.folders.browse.request',
  'patch.session_history.request',
  'patch.host_files.request',
  'patch.host_files.open',
  'patch.mcp_app.request',
  'patch.host_search.request',
  'patch.host_search.close',
  'patch.voiceprint.request',
] as const satisfies readonly WireEventType[];

export type HostAddressedSurfaceEventType = (typeof HOST_ADDRESSED_SURFACE_EVENTS)[number];

const HOST_ADDRESSED_SURFACE_EVENT_SET: ReadonlySet<string> = new Set(
  HOST_ADDRESSED_SURFACE_EVENTS,
);

/** Does this frame type carry a `hostId` a surface chose? */
export function isHostAddressedSurfaceEvent(type: string): type is HostAddressedSurfaceEventType {
  return HOST_ADDRESSED_SURFACE_EVENT_SET.has(type);
}

// ---------------------------------------------------------------------------
// Discriminated union

export const WireEvent = z.discriminatedUnion('type', [
  // Session
  ChatSpawnedEvent,
  ChatMessageEvent,
  ChatInputAckEvent,
  ChangeEvent,
  ChangeResultEvent,
  ChatMessageDeltaEvent,
  ChatToolCallEvent,
  ChatToolResultEvent,
  ChatProviderContextEvent,
  ChatContextEvent,
  ChatJudgeRulingEvent,
  ChatNoteEvent,
  ChatPermissionRequestEvent,
  ChatPermissionExpiryUpdateEvent,
  ChatArtifactEvent,
  ChatToolRunSummaryEvent,
  ChatVoiceHandoffEvent,
  ChatStateEvent,
  HostChatFactsEvent,
  ChatStoppedEvent,
  ChatRunningEvent,
  ChatRunningStopEvent,
  ChatQueuedEvent,
  ChatDequeuedEvent,
  ChatQueueRefusedEvent,
  ChatBranchesEvent,
  ChatErrorEvent,
  HostOnlineEvent,
  HostOfflineEvent,
  HostHealthEvent,
  HostUnauthenticatedEvent,
  HostInfoEvent,
  HostAccountEvent,
  DeviceSessionEvent,
  CallRecordEvent,
  CallSetEvent,
  CallCommandEvent,
  CallAckEvent,
  CallSurfaceGoneEvent,
  CallTakeEvent,
  CallTakeResponseEvent,
  CallReleaseEvent,
  CallRefusedEvent,
  PatchCallSwitchEvent,
  PatchCallSwitchResponseEvent,
  PatchCallActionEvent,
  PatchCallActionResponseEvent,
  FoldersListEvent,
  FoldersUpdatedEvent,
  // Composer drafts (spec/14 § Composer — server-owned)
  ComposerDraftSetEvent,
  ComposerDraftClearEvent,
  ComposerDraftUpdatedEvent,
  ComposerDraftClearedEvent,
  ComposerDraftListEvent,
  ComposerDraftAttachmentsChangedEvent,
  ComposerDraftAttachmentsListEvent,
  ViewPositionSetEvent,
  ViewPositionUpdatedEvent,
  ListViewSetEvent,
  ListViewUpdatedEvent,
  NewChatDraftSetEvent,
  NewChatDraftRemoveEvent,
  NewChatDraftUpdatedEvent,
  NewChatDraftRemovedEvent,
  NewChatDraftListEvent,
  NewChatDraftAttachmentsChangedEvent,
  NewChatDraftAttachmentsListEvent,
  TasksStateEvent,
  TasksOpEvent,
  TasksPlaceEvent,
  // Host controls (spec/03 § Host events)
  HostRenameEvent,
  HostRemovedEvent,
  SigninRequestedEvent,
  SigninResolvedEvent,
  CheckDeviceRequestedEvent,
  CheckDeviceResolvedEvent,
  HostSettingsEvent,
  HostMemorySyncEvent,
  HostMemoryUpEvent,
  MemoryChangesEvent,
  MemoriesChangedEvent,
  HostComponentInstallEvent,
  HostBackendInstallEvent,
  HostComponentRemoveEvent,
  HostComponentProgressEvent,
  HostUpdateEvent,
  HostStageEvent,
  HostRestartingEvent,
  HostUpdateFailedEvent,
  HostFolderAddEvent,
  HostClaudeMcpSaveEvent,
  HostClaudeMcpRemoveEvent,
  HostFolderRemoveEvent,
  HostTrustedFolderAddEvent,
  HostTrustedFolderRemoveEvent,
  ServerMoveProgressEvent,
  ServerMoveStartEvent,
  ServerEndpointEvent,
  SettingsSnapshotEvent,
  SettingsAppliedEvent,
  SettingsChangedEvent,
  NotificationsChangedEvent,
  TimersChangedEvent,
  ChatsMovedEvent,
  TimersRequestEvent,
  TimersResponseEvent,
  ScreensRequestEvent,
  ScreensResponseEvent,
  CardsChangedEvent,
  SettingsSecretUpdateEvent,
  SettingsAccountSignedInEvent,
  HostBackendAddAccountEvent,
  HostBackendUsageRefreshEvent,
  HostVoiceCatalogRefreshEvent,
  // Surface
  ChatInputEvent,
  ChatSettingsEvent,
  ChatPermissionResponseEvent,
  ChatSpawnRequestEvent,
  ChatStopRequestEvent,
  ChatContinueRequestEvent,
  ChatHeldInputExpiredEvent,
  ChatHostOfflineSpanEvent,
  ChatToolCancelRequestEvent,
  ChatUnqueueRequestEvent,
  ChatResumeNowRequestEvent,
  ChatPromoteRequestEvent,
  ChatEditQueuedRequestEvent,
  ChatForkRequestEvent,
  ChatSideRequestEvent,
  ChatBranchSwitchRequestEvent,
  ChatBranchRenameRequestEvent,
  ChatSendBackRequestEvent,
  ChatResumeRequestEvent,
  ChatFocusChangeEvent,
  ChatQuestionActivityEvent,
  ChatPinRequestEvent,
  MeetingControlRequestEvent,
  MeetingGetRequestEvent,
  MeetingAudioRetryRequestEvent,
  MeetingAudioEvent,
  MeetingActionRequestEvent,
  MeetingNotesRequestEvent,
  MeetingMyNotesRequestEvent,
  MeetingWriteupRequestEvent,
  MeetingResearchRequestEvent,
  MeetingStateEvent,
  ChatArchiveRequestEvent,
  ChatDisableRequestEvent,
  ChatRotateRequestEvent,
  ManagerFinishedRunEvent,
  ManagerFinishedResultEvent,
  ChatSnoozeRequestEvent,
  ChatSnoozeBackClearRequestEvent,
  ChatReportSeenRequestEvent,
  ReportsStateEvent,
  ChatHideRequestEvent,
  ChatDeleteRequestEvent,
  ChatGoalRequestEvent,
  ChatTodosRequestEvent,
  ChatDecisionRequestEvent,
  ChatRenameRequestEvent,
  ChatTrustFolderRequestEvent,
  ChatLevelUndoEvent,
  ChatUntrustFolderRequestEvent,
  ChatReminderRequestEvent,
  ChatLoopRequestEvent,
  ChatModelRequestEvent,
  ChatHandoffRecoverRequestEvent,
  ChatAccountRequestEvent,
  ChatEffortRequestEvent,
  PatchBrowserViewFrameEvent,
  PatchBrowserViewWatchEvent,
  PatchBrowserViewStatusEvent,
  PatchBrowserViewStopEvent,
  PatchBrowserHandoffStateEvent,
  PatchBrowserHandoffInputEvent,
  PatchBrowserHandoffControlEvent,
  PatchBrowserViewInputEvent,
  PatchBrowserViewDriveEvent,
  PatchBrowserViewOpenEvent,
  PatchBrowserViewClipboardEvent,
  PatchBrowserViewFormEvent,
  SurfaceHeartbeatEvent,
  SurfaceHeartbeatAckEvent,
  SurfaceForegroundedEvent,
  SurfaceSpeechEnginesEvent,
  SurfaceInputEvent,
  SurfaceBackgroundedEvent,
  // Cross-chat
  PatchPeekRequestEvent,
  PatchPeekResponseEvent,
  PatchSendToEvent,
  PatchSendToResponseEvent,
  PatchReplyRequestEvent,
  PatchReplyResponseEvent,
  PatchSpawnEvent,
  PatchSpawnResponseEvent,
  PatchHistoryRequestEvent,
  PatchHistoryResponseEvent,
  PatchHostLogRequestEvent,
  PatchHostLogResponseEvent,
  PatchListChatsRequestEvent,
  PatchListChatsResponseEvent,
  PatchSearchChatsRequestEvent,
  PatchSearchChatsResponseEvent,
  PatchActivityRequestEvent,
  PatchActivityResponseEvent,
  PatchBrowserUseRequestEvent,
  PatchBrowserUseResponseEvent,
  PatchScreenControlRequestEvent,
  PatchScreenControlDriveEvent,
  PatchStopEvent,
  PatchStopResponseEvent,
  PatchSnoozeEvent,
  PatchSnoozeResponseEvent,
  PatchJobCreateEvent,
  PatchJobUpdateEvent,
  PatchJobDeleteEvent,
  PatchJobToggleEvent,
  PatchJobsRequestEvent,
  PatchJobsRunRequestEvent,
  PatchJobsResponseEvent,
  PatchWebhooksRequestEvent,
  PatchWebhooksResponseEvent,
  PatchGoalDraftRequestEvent,
  PatchGoalDraftResponseEvent,
  PatchBackgroundTaskStatsRequestEvent,
  PatchBackgroundTaskStatsResponseEvent,
  PatchDelegateControlRequestEvent,
  PatchDelegateControlResponseEvent,
  PatchWatchCheckInRequestEvent,
  PatchWatchCheckInResponseEvent,
  PatchWatchOutputRequestEvent,
  PatchWatchOutputResponseEvent,
  HostQueueInputEvent,
  ChatTurnStartedEvent,
  ChatTurnEndedEvent,
  HostRecordImportEvent,
  HostRecordImportAckEvent,
  HostOutboxEvent,
  HostOutboxAckEvent,
  HostInboxEvent,
  HostInboxAckEvent,
  ChatHistoryRequestEvent,
  ChatHistoryEvent,
  FeedResumeEvent,
  FeedFollowEvent,
  FeedResetEvent,
  HostReconciledEvent,
  ChatMovedEvent,
  ChatQueueHeldEvent,
  PatchSkillsRequestEvent,
  PatchSkillsResponseEvent,
  PatchModelsRequestEvent,
  PatchModelsResponseEvent,
  PatchBackendsRequestEvent,
  PatchBackendsResponseEvent,
  PatchRecurrenceTranslateRequestEvent,
  PatchRecurrenceTranslateResponseEvent,
  PatchFoldersBrowseRequestEvent,
  PatchFoldersBrowseResponseEvent,
  PatchSessionHistoryRequestEvent,
  PatchSessionHistoryResponseEvent,
  PatchHostFilesRequestEvent,
  PatchHostFilesResponseEvent,
  PatchHostFilesOpenEvent,
  PatchMcpAppRequestEvent,
  PatchMcpAppResponseEvent,
  PatchVoiceprintRequestEvent,
  PatchVoiceprintResponseEvent,
  PatchHostSearchRequestEvent,
  PatchHostSearchCancelEvent,
  PatchHostSearchCloseEvent,
  PatchHostFileChangedEvent,
  PatchHostFileActivityEvent,
  PatchHostSearchResultEvent,
  PatchHostSearchDoneEvent,
  PatchBlobRequestEvent,
  PatchBlobResponseEvent,
  PatchTtsRequestEvent,
  PatchTtsResponseEvent,
  PatchAwsProfileCheckRequestEvent,
  PatchAwsProfileCheckResponseEvent,
  CredentialRequestEvent,
  CredentialResponseEvent,
  CredentialUsageProbeEvent,
  CredentialUsageReadingEvent,
  HostAccountSpendEvent,
  // Terminal sessions
  PatchTerminalOpenEvent,
  PatchTerminalInputEvent,
  PatchTerminalSignalEvent,
  PatchTerminalCloseEvent,
  PatchTerminalResizeEvent,
  PatchTerminalReadyEvent,
  PatchTerminalOutputEvent,
  PatchTerminalCommandExitEvent,
  PatchTerminalExitEvent,
  PatchTerminalErrorEvent,
  WebBotAuthSignRequestEvent,
  WebBotAuthSignResponseEvent,
  // Audio relay over the host link
  PatchAudioRelayOpenEvent,
  PatchAudioRelayReadyEvent,
  PatchAudioRelayFrameEvent,
  PatchAudioRelayCloseEvent,
  PatchAudioRelayErrorEvent,
  // Script jobs
  JobExecRequestEvent,
  JobExecResultEvent,
  // Wake host
  HostWakeRequestEvent,
  HostWakeResultEvent,
  // Message hooks
  HookCheckRequestEvent,
  HookCheckResultEvent,
  HookAgentResponseCheckRequestEvent,
  HookAgentResponseOutcomeEvent,
  // Voice-note clip transcription
  PatchVoiceNoteTranscribeRequestEvent,
  PatchVoiceNoteTranscribeResponseEvent,
  PatchVoiceTurnCheckRequestEvent,
  PatchVoiceTurnCheckResponseEvent,
  PatchVoiceDirectTranscribeRequestEvent,
  PatchVoiceDirectTranscribeResponseEvent,
  PatchVoiceDirectSpeakRequestEvent,
  PatchVoiceDirectSpeakResponseEvent,
  PatchVoiceDirectSpeakChunkEvent,
  PatchVoiceDirectSpeakCancelEvent,
  PatchVoiceDirectFluxOpenEvent,
  PatchVoiceDirectFluxAudioEvent,
  PatchVoiceDirectFluxCloseEvent,
  PatchVoiceDirectFluxEventEvent,
  PatchVoiceDirectFluxClosedEvent,
  PatchVoiceDirectCallStartEvent,
  PatchVoiceDirectCallTimingEvent,
  PatchVoiceDirectCallReadingEvent,
  PatchVoiceDirectCallEndEvent,
  // Composer attachment store
  PatchAttachmentStoreRequestEvent,
  PatchAttachmentStoreResponseEvent,
  PatchAttachmentDeleteRequestEvent,
  PatchAttachmentDeleteResponseEvent,
  // Artifacts
  PatchArtifactPublishRequestEvent,
  PatchArtifactPublishResponseEvent,
  // Pads
  PatchPadRequestEvent,
  PatchPadResponseEvent,
  PatchAccountsRequestEvent,
  PatchAccountsResponseEvent,
  PatchApiRequestEvent,
  PatchApiResponseEvent,
  PatchEventsSubscribeEvent,
  PatchEventsUnsubscribeEvent,
  PatchEventsEventEvent,
  // Notifications
  NotifyEvent,
  PatchCallEvent,
  PhoneControlEvent,
  VoiceResultEvent,
  ChatCallRequestEvent,
  ChatSpeakEvent,
  DeviceLogRequestEvent,
  // Dev/test diagnostic (server → host)
  PatchDiagInjectPermissionEvent,
  PatchDiagVoiceInjectEvent,
  // Control
  HelloEvent,
  AckEvent,
  // Auth
  PairingNonceEvent,
  PairingSignedCredentialEvent,
  AuthRevokedEvent,
  AuthExpiredEvent,
  AuthChallengeEvent,
  AuthProofEvent,
  AuthOkEvent,
]);
export type WireEvent = z.infer<typeof WireEvent>;

export type WireEventType = WireEvent['type'];

// Lookup table — useful for tests and for consumers wanting to validate
// a single event type without re-running the whole union.
export const EVENT_SCHEMAS = {
  'chat.spawned': ChatSpawnedEvent,
  'chat.message': ChatMessageEvent,
  'chat.input_ack': ChatInputAckEvent,
  change: ChangeEvent,
  'change.result': ChangeResultEvent,
  'chat.message_delta': ChatMessageDeltaEvent,
  'chat.tool_call': ChatToolCallEvent,
  'chat.tool_result': ChatToolResultEvent,
  'chat.provider_context': ChatProviderContextEvent,
  'chat.context': ChatContextEvent,
  'chat.judge_ruling': ChatJudgeRulingEvent,
  'chat.note': ChatNoteEvent,
  'chat.permission_request': ChatPermissionRequestEvent,
  'chat.permission_expiry_update': ChatPermissionExpiryUpdateEvent,
  'chat.artifact': ChatArtifactEvent,
  'chat.tool_run_summary': ChatToolRunSummaryEvent,
  'chat.voice_handoff': ChatVoiceHandoffEvent,
  'chat.state': ChatStateEvent,
  'host.chat_facts': HostChatFactsEvent,
  'chat.stopped': ChatStoppedEvent,
  'chat.running': ChatRunningEvent,
  'chat.running_stop': ChatRunningStopEvent,
  'chat.queued': ChatQueuedEvent,
  'chat.dequeued': ChatDequeuedEvent,
  'chat.queue_refused': ChatQueueRefusedEvent,
  'chat.branches': ChatBranchesEvent,
  'chat.error': ChatErrorEvent,
  'host.online': HostOnlineEvent,
  'host.offline': HostOfflineEvent,
  'host.health': HostHealthEvent,
  'host.unauthenticated': HostUnauthenticatedEvent,
  'host.host': HostInfoEvent,
  'host.account': HostAccountEvent,
  'device.session': DeviceSessionEvent,
  'call.record': CallRecordEvent,
  'call.set': CallSetEvent,
  'call.command': CallCommandEvent,
  'call.ack': CallAckEvent,
  'call.surface_gone': CallSurfaceGoneEvent,
  'call.take': CallTakeEvent,
  'call.take.response': CallTakeResponseEvent,
  'call.release': CallReleaseEvent,
  'call.refused': CallRefusedEvent,
  'patch.call_switch': PatchCallSwitchEvent,
  'patch.call_switch.response': PatchCallSwitchResponseEvent,
  'patch.call_action': PatchCallActionEvent,
  'patch.call_action.response': PatchCallActionResponseEvent,
  'folders.list': FoldersListEvent,
  'folders.updated': FoldersUpdatedEvent,
  'composer_draft.set': ComposerDraftSetEvent,
  'composer_draft.clear': ComposerDraftClearEvent,
  'composer_draft.updated': ComposerDraftUpdatedEvent,
  'composer_draft.cleared': ComposerDraftClearedEvent,
  'composer_draft.list': ComposerDraftListEvent,
  'composer_draft.attachments_changed': ComposerDraftAttachmentsChangedEvent,
  'composer_draft.attachments_list': ComposerDraftAttachmentsListEvent,
  'view_position.set': ViewPositionSetEvent,
  'view_position.updated': ViewPositionUpdatedEvent,
  'list_view.set': ListViewSetEvent,
  'list_view.updated': ListViewUpdatedEvent,
  'new_chat_draft.set': NewChatDraftSetEvent,
  'new_chat_draft.remove': NewChatDraftRemoveEvent,
  'new_chat_draft.updated': NewChatDraftUpdatedEvent,
  'new_chat_draft.removed': NewChatDraftRemovedEvent,
  'new_chat_draft.list': NewChatDraftListEvent,
  'new_chat_draft.attachments_changed': NewChatDraftAttachmentsChangedEvent,
  'new_chat_draft.attachments_list': NewChatDraftAttachmentsListEvent,
  'tasks.state': TasksStateEvent,
  'tasks.op': TasksOpEvent,
  'tasks.place': TasksPlaceEvent,
  'host.rename': HostRenameEvent,
  'host.removed': HostRemovedEvent,
  'signin.requested': SigninRequestedEvent,
  'signin.resolved': SigninResolvedEvent,
  'check.device_requested': CheckDeviceRequestedEvent,
  'check.device_resolved': CheckDeviceResolvedEvent,
  'host.settings': HostSettingsEvent,
  'host.memory_sync': HostMemorySyncEvent,
  'host.memory_up': HostMemoryUpEvent,
  'memory.changes': MemoryChangesEvent,
  'memories.changed': MemoriesChangedEvent,
  'host.component_install': HostComponentInstallEvent,
  'host.backend_install': HostBackendInstallEvent,
  'host.component_remove': HostComponentRemoveEvent,
  'host.component_progress': HostComponentProgressEvent,
  'host.update': HostUpdateEvent,
  'host.stage': HostStageEvent,
  'host.restarting': HostRestartingEvent,
  'host.update_failed': HostUpdateFailedEvent,
  'host.folder_add': HostFolderAddEvent,
  'host.folder_remove': HostFolderRemoveEvent,
  'host.trusted_folder_add': HostTrustedFolderAddEvent,
  'host.trusted_folder_remove': HostTrustedFolderRemoveEvent,
  'host.claude_mcp_save': HostClaudeMcpSaveEvent,
  'host.claude_mcp_remove': HostClaudeMcpRemoveEvent,
  'server.move.progress': ServerMoveProgressEvent,
  'server.move.start': ServerMoveStartEvent,
  'server.endpoint': ServerEndpointEvent,
  'settings.snapshot': SettingsSnapshotEvent,
  'settings.applied': SettingsAppliedEvent,
  'settings.changed': SettingsChangedEvent,
  'notifications.changed': NotificationsChangedEvent,
  'timers.changed': TimersChangedEvent,
  'chats.moved': ChatsMovedEvent,
  'timers.request': TimersRequestEvent,
  'timers.response': TimersResponseEvent,
  'screens.request': ScreensRequestEvent,
  'screens.response': ScreensResponseEvent,
  'cards.changed': CardsChangedEvent,
  'settings.secret_update': SettingsSecretUpdateEvent,
  'settings.account_signed_in': SettingsAccountSignedInEvent,
  'host.backend_add_account': HostBackendAddAccountEvent,
  'host.backend_usage_refresh': HostBackendUsageRefreshEvent,
  'host.voice_catalog_refresh': HostVoiceCatalogRefreshEvent,
  'chat.input': ChatInputEvent,
  'chat.settings': ChatSettingsEvent,
  'chat.permission_response': ChatPermissionResponseEvent,
  'chat.spawn_request': ChatSpawnRequestEvent,
  'chat.stop_request': ChatStopRequestEvent,
  'chat.continue_request': ChatContinueRequestEvent,
  'chat.held_input_expired': ChatHeldInputExpiredEvent,
  'chat.host_offline_span': ChatHostOfflineSpanEvent,
  'chat.tool_cancel_request': ChatToolCancelRequestEvent,
  'chat.unqueue_request': ChatUnqueueRequestEvent,
  'chat.resume_now_request': ChatResumeNowRequestEvent,
  'chat.promote_request': ChatPromoteRequestEvent,
  'chat.edit_queued_request': ChatEditQueuedRequestEvent,
  'chat.fork_request': ChatForkRequestEvent,
  'chat.side_request': ChatSideRequestEvent,
  'chat.branch_switch_request': ChatBranchSwitchRequestEvent,
  'chat.branch_rename_request': ChatBranchRenameRequestEvent,
  'chat.send_back_request': ChatSendBackRequestEvent,
  'chat.resume_request': ChatResumeRequestEvent,
  'chat.focus_change': ChatFocusChangeEvent,
  'chat.question_activity': ChatQuestionActivityEvent,
  'chat.pin_request': ChatPinRequestEvent,
  'meeting.control_request': MeetingControlRequestEvent,
  'meeting.get_request': MeetingGetRequestEvent,
  'meeting.audio_retry_request': MeetingAudioRetryRequestEvent,
  'meeting.audio': MeetingAudioEvent,
  'meeting.action_request': MeetingActionRequestEvent,
  'meeting.notes_request': MeetingNotesRequestEvent,
  'meeting.my_notes_request': MeetingMyNotesRequestEvent,
  'meeting.writeup_request': MeetingWriteupRequestEvent,
  'meeting.research_request': MeetingResearchRequestEvent,
  'meeting.state': MeetingStateEvent,
  'chat.archive_request': ChatArchiveRequestEvent,
  'chat.disable_request': ChatDisableRequestEvent,
  'chat.rotate_request': ChatRotateRequestEvent,
  'manager.finished_run': ManagerFinishedRunEvent,
  'manager.finished_result': ManagerFinishedResultEvent,
  'chat.snooze_request': ChatSnoozeRequestEvent,
  'chat.snooze_back_clear_request': ChatSnoozeBackClearRequestEvent,
  'chat.report_seen_request': ChatReportSeenRequestEvent,
  'reports.state': ReportsStateEvent,
  'chat.hide_request': ChatHideRequestEvent,
  'chat.delete_request': ChatDeleteRequestEvent,
  'chat.goal_request': ChatGoalRequestEvent,
  'chat.todos_request': ChatTodosRequestEvent,
  'chat.decision_request': ChatDecisionRequestEvent,
  'chat.rename_request': ChatRenameRequestEvent,
  'chat.reminder_request': ChatReminderRequestEvent,
  'chat.trust_folder_request': ChatTrustFolderRequestEvent,
  'chat.level_undo': ChatLevelUndoEvent,
  'chat.untrust_folder_request': ChatUntrustFolderRequestEvent,
  'chat.loop_request': ChatLoopRequestEvent,
  'chat.model_request': ChatModelRequestEvent,
  'chat.handoff_recover_request': ChatHandoffRecoverRequestEvent,
  'chat.account_request': ChatAccountRequestEvent,
  'chat.effort_request': ChatEffortRequestEvent,
  'patch.browser_view.frame': PatchBrowserViewFrameEvent,
  'patch.browser_view.watch': PatchBrowserViewWatchEvent,
  'patch.browser_view.status': PatchBrowserViewStatusEvent,
  'patch.browser_view.stop': PatchBrowserViewStopEvent,
  'patch.browser_handoff.state': PatchBrowserHandoffStateEvent,
  'patch.browser_handoff.input': PatchBrowserHandoffInputEvent,
  'patch.browser_handoff.control': PatchBrowserHandoffControlEvent,
  'patch.browser_view.input': PatchBrowserViewInputEvent,
  'patch.browser_view.drive': PatchBrowserViewDriveEvent,
  'patch.browser_view.open': PatchBrowserViewOpenEvent,
  'patch.browser_view.clipboard': PatchBrowserViewClipboardEvent,
  'patch.browser_view.form': PatchBrowserViewFormEvent,
  'surface.heartbeat': SurfaceHeartbeatEvent,
  'surface.heartbeat_ack': SurfaceHeartbeatAckEvent,
  'surface.foregrounded': SurfaceForegroundedEvent,
  'surface.speech_engines': SurfaceSpeechEnginesEvent,
  'surface.input': SurfaceInputEvent,
  'surface.backgrounded': SurfaceBackgroundedEvent,
  'patch.peek.request': PatchPeekRequestEvent,
  'patch.peek.response': PatchPeekResponseEvent,
  'patch.send_to': PatchSendToEvent,
  'patch.send_to.response': PatchSendToResponseEvent,
  'patch.reply.request': PatchReplyRequestEvent,
  'patch.reply.response': PatchReplyResponseEvent,
  'patch.spawn': PatchSpawnEvent,
  'patch.spawn.response': PatchSpawnResponseEvent,
  'patch.history.request': PatchHistoryRequestEvent,
  'patch.history.response': PatchHistoryResponseEvent,
  'patch.host_log.request': PatchHostLogRequestEvent,
  'patch.host_log.response': PatchHostLogResponseEvent,
  'patch.list_chats.request': PatchListChatsRequestEvent,
  'patch.list_chats.response': PatchListChatsResponseEvent,
  'patch.search_chats.request': PatchSearchChatsRequestEvent,
  'patch.search_chats.response': PatchSearchChatsResponseEvent,
  'patch.activity.request': PatchActivityRequestEvent,
  'patch.activity.response': PatchActivityResponseEvent,
  'patch.browser_use.request': PatchBrowserUseRequestEvent,
  'patch.browser_use.response': PatchBrowserUseResponseEvent,
  'patch.screen_control.request': PatchScreenControlRequestEvent,
  'patch.screen_control.drive': PatchScreenControlDriveEvent,
  'patch.stop': PatchStopEvent,
  'patch.stop.response': PatchStopResponseEvent,
  'patch.snooze': PatchSnoozeEvent,
  'patch.snooze.response': PatchSnoozeResponseEvent,
  'patch.job_create': PatchJobCreateEvent,
  'patch.job_update': PatchJobUpdateEvent,
  'patch.job_delete': PatchJobDeleteEvent,
  'patch.job_toggle': PatchJobToggleEvent,
  'patch.jobs.request': PatchJobsRequestEvent,
  'patch.jobs.run.request': PatchJobsRunRequestEvent,
  'patch.jobs.response': PatchJobsResponseEvent,
  'patch.webhooks.request': PatchWebhooksRequestEvent,
  'patch.webhooks.response': PatchWebhooksResponseEvent,
  'patch.goal_draft.request': PatchGoalDraftRequestEvent,
  'patch.goal_draft.response': PatchGoalDraftResponseEvent,
  'patch.background_task_stats.request': PatchBackgroundTaskStatsRequestEvent,
  'patch.background_task_stats.response': PatchBackgroundTaskStatsResponseEvent,
  'patch.delegate_control.request': PatchDelegateControlRequestEvent,
  'patch.delegate_control.response': PatchDelegateControlResponseEvent,
  'patch.watch_checkin.request': PatchWatchCheckInRequestEvent,
  'patch.watch_checkin.response': PatchWatchCheckInResponseEvent,
  'patch.watch_output.request': PatchWatchOutputRequestEvent,
  'patch.watch_output.response': PatchWatchOutputResponseEvent,
  'host.queue_input': HostQueueInputEvent,
  'chat.turn_started': ChatTurnStartedEvent,
  'chat.turn_ended': ChatTurnEndedEvent,
  'host.record_import': HostRecordImportEvent,
  'host.record_import_ack': HostRecordImportAckEvent,
  'host.outbox': HostOutboxEvent,
  'host.outbox_ack': HostOutboxAckEvent,
  'host.inbox': HostInboxEvent,
  'host.inbox_ack': HostInboxAckEvent,
  'chat.history_request': ChatHistoryRequestEvent,
  'chat.history': ChatHistoryEvent,
  'feed.resume': FeedResumeEvent,
  'feed.follow': FeedFollowEvent,
  'feed.reset': FeedResetEvent,
  'host.reconciled': HostReconciledEvent,
  'chat.moved': ChatMovedEvent,
  'chat.queue_held': ChatQueueHeldEvent,
  'patch.skills.request': PatchSkillsRequestEvent,
  'patch.skills.response': PatchSkillsResponseEvent,
  'patch.models.request': PatchModelsRequestEvent,
  'patch.models.response': PatchModelsResponseEvent,
  'patch.backends.request': PatchBackendsRequestEvent,
  'patch.backends.response': PatchBackendsResponseEvent,
  'patch.recurrence.translate.request': PatchRecurrenceTranslateRequestEvent,
  'patch.recurrence.translate.response': PatchRecurrenceTranslateResponseEvent,
  'patch.folders.browse.request': PatchFoldersBrowseRequestEvent,
  'patch.folders.browse.response': PatchFoldersBrowseResponseEvent,
  'patch.session_history.request': PatchSessionHistoryRequestEvent,
  'patch.session_history.response': PatchSessionHistoryResponseEvent,
  'patch.host_files.request': PatchHostFilesRequestEvent,
  'patch.host_files.response': PatchHostFilesResponseEvent,
  'patch.host_files.open': PatchHostFilesOpenEvent,
  'patch.mcp_app.request': PatchMcpAppRequestEvent,
  'patch.mcp_app.response': PatchMcpAppResponseEvent,
  'patch.voiceprint.request': PatchVoiceprintRequestEvent,
  'patch.voiceprint.response': PatchVoiceprintResponseEvent,
  'patch.host_search.request': PatchHostSearchRequestEvent,
  'patch.host_search.cancel': PatchHostSearchCancelEvent,
  'patch.host_search.close': PatchHostSearchCloseEvent,
  'patch.host_file_changed': PatchHostFileChangedEvent,
  'patch.host_file_activity': PatchHostFileActivityEvent,
  'patch.host_search.result': PatchHostSearchResultEvent,
  'patch.host_search.done': PatchHostSearchDoneEvent,
  'patch.blob.request': PatchBlobRequestEvent,
  'patch.blob.response': PatchBlobResponseEvent,
  'patch.tts.request': PatchTtsRequestEvent,
  'patch.tts.response': PatchTtsResponseEvent,
  'patch.aws_profile_check.request': PatchAwsProfileCheckRequestEvent,
  'patch.aws_profile_check.response': PatchAwsProfileCheckResponseEvent,
  'credential.request': CredentialRequestEvent,
  'credential.response': CredentialResponseEvent,
  'credential.usage_probe': CredentialUsageProbeEvent,
  'credential.usage_reading': CredentialUsageReadingEvent,
  'host.account_spend': HostAccountSpendEvent,
  'patch.terminal.open': PatchTerminalOpenEvent,
  'patch.terminal.input': PatchTerminalInputEvent,
  'patch.terminal.signal': PatchTerminalSignalEvent,
  'patch.terminal.close': PatchTerminalCloseEvent,
  'patch.terminal.resize': PatchTerminalResizeEvent,
  'patch.terminal.ready': PatchTerminalReadyEvent,
  'patch.terminal.output': PatchTerminalOutputEvent,
  'patch.terminal.command-exit': PatchTerminalCommandExitEvent,
  'patch.terminal.exit': PatchTerminalExitEvent,
  'patch.terminal.error': PatchTerminalErrorEvent,
  'web_bot_auth.sign_request': WebBotAuthSignRequestEvent,
  'web_bot_auth.sign_response': WebBotAuthSignResponseEvent,
  'patch.audio_relay.open': PatchAudioRelayOpenEvent,
  'patch.audio_relay.ready': PatchAudioRelayReadyEvent,
  'patch.audio_relay.frame': PatchAudioRelayFrameEvent,
  'patch.audio_relay.close': PatchAudioRelayCloseEvent,
  'patch.audio_relay.error': PatchAudioRelayErrorEvent,
  'job.exec_request': JobExecRequestEvent,
  'job.exec_result': JobExecResultEvent,
  'host.wake_request': HostWakeRequestEvent,
  'host.wake_result': HostWakeResultEvent,
  'hook.check_request': HookCheckRequestEvent,
  'hook.check_result': HookCheckResultEvent,
  'hook.agent_response_check_request': HookAgentResponseCheckRequestEvent,
  'hook.agent_response_outcome': HookAgentResponseOutcomeEvent,
  'patch.voice_note.transcribe_request': PatchVoiceNoteTranscribeRequestEvent,
  'patch.voice_note.transcribe_response': PatchVoiceNoteTranscribeResponseEvent,
  'patch.voice.turn_check_request': PatchVoiceTurnCheckRequestEvent,
  'patch.voice.turn_check_response': PatchVoiceTurnCheckResponseEvent,
  'patch.voice.direct_transcribe_request': PatchVoiceDirectTranscribeRequestEvent,
  'patch.voice.direct_transcribe_response': PatchVoiceDirectTranscribeResponseEvent,
  'patch.voice.direct_speak_request': PatchVoiceDirectSpeakRequestEvent,
  'patch.voice.direct_speak_response': PatchVoiceDirectSpeakResponseEvent,
  'patch.voice.direct_speak_chunk': PatchVoiceDirectSpeakChunkEvent,
  'patch.voice.direct_speak_cancel': PatchVoiceDirectSpeakCancelEvent,
  'patch.voice.direct_flux_open': PatchVoiceDirectFluxOpenEvent,
  'patch.voice.direct_flux_audio': PatchVoiceDirectFluxAudioEvent,
  'patch.voice.direct_flux_close': PatchVoiceDirectFluxCloseEvent,
  'patch.voice.direct_flux_event': PatchVoiceDirectFluxEventEvent,
  'patch.voice.direct_flux_closed': PatchVoiceDirectFluxClosedEvent,
  'patch.voice.direct_call_start': PatchVoiceDirectCallStartEvent,
  'patch.voice.direct_call_timing': PatchVoiceDirectCallTimingEvent,
  'patch.voice.direct_call_reading': PatchVoiceDirectCallReadingEvent,
  'patch.voice.direct_call_end': PatchVoiceDirectCallEndEvent,
  'patch.attachment.store_request': PatchAttachmentStoreRequestEvent,
  'patch.attachment.store_response': PatchAttachmentStoreResponseEvent,
  'patch.attachment.delete_request': PatchAttachmentDeleteRequestEvent,
  'patch.attachment.delete_response': PatchAttachmentDeleteResponseEvent,
  'patch.artifact.publish_request': PatchArtifactPublishRequestEvent,
  'patch.artifact.publish_response': PatchArtifactPublishResponseEvent,
  'patch.pad.request': PatchPadRequestEvent,
  'patch.pad.response': PatchPadResponseEvent,
  'patch.accounts.request': PatchAccountsRequestEvent,
  'patch.accounts.response': PatchAccountsResponseEvent,
  'patch.api.request': PatchApiRequestEvent,
  'patch.api.response': PatchApiResponseEvent,
  'patch.events.subscribe': PatchEventsSubscribeEvent,
  'patch.events.unsubscribe': PatchEventsUnsubscribeEvent,
  'patch.events.event': PatchEventsEventEvent,
  notify: NotifyEvent,
  'patch.call': PatchCallEvent,
  'phone.control': PhoneControlEvent,
  'voice.result': VoiceResultEvent,
  'chat.call_request': ChatCallRequestEvent,
  'chat.speak': ChatSpeakEvent,
  'device.log_request': DeviceLogRequestEvent,
  'patch.diag.inject_permission': PatchDiagInjectPermissionEvent,
  'patch.diag.voice_inject': PatchDiagVoiceInjectEvent,
  hello: HelloEvent,
  ack: AckEvent,
  'pairing.nonce': PairingNonceEvent,
  'pairing.signed_credential': PairingSignedCredentialEvent,
  'auth.revoked': AuthRevokedEvent,
  'auth.expired': AuthExpiredEvent,
  'auth.challenge': AuthChallengeEvent,
  'auth.proof': AuthProofEvent,
  'auth.ok': AuthOkEvent,
} as const satisfies Record<WireEventType, z.ZodTypeAny>;

/**
 * One leg a frame travels: who puts it on a socket, and who it is for. A leg between a host and a
 * surface passes through the server, which relays or forwards it.
 */
export type WireRoute =
  | 'host>server'
  | 'host>surface'
  | 'surface>server'
  | 'surface>host'
  | 'server>host'
  | 'server>surface';

export type WireParty = 'host' | 'surface' | 'server';

export interface WireDirection {
  routes: readonly WireRoute[];
  /**
   * A host-sent frame's `hostId` names the host that sent it, and one naming another host is
   * refused. `target`: this type's `hostId` is the host the frame is sent on to.
   */
  hostId?: 'target';
}

const via = (...routes: WireRoute[]): WireDirection => ({ routes });
const HOST_TO_SERVER = via('host>server');
const HOST_TO_SURFACES = via('host>surface');
const HOST_OR_SERVER_TO_SURFACES = via('host>surface', 'server>surface');
const SURFACE_TO_SERVER = via('surface>server');
const SURFACE_TO_HOST = via('surface>host');
const SERVER_TO_HOST = via('server>host');
const SERVER_TO_SURFACES = via('server>surface');
/** In the schema, and no current sender or reader. */
const UNSENT = via();

/**
 * Who may send each frame type and where it goes. Every socket enforces it: the server refuses a
 * type its sender may not send, relays to surfaces only what is declared `host>surface`, and a
 * surface ignores what is never sent to one.
 */
export const EVENT_DIRECTIONS = {
  'chat.spawned': HOST_TO_SURFACES,
  'chat.message': HOST_OR_SERVER_TO_SURFACES,
  'chat.input_ack': HOST_OR_SERVER_TO_SURFACES,
  change: SURFACE_TO_SERVER,
  'change.result': SERVER_TO_SURFACES,
  'chat.message_delta': HOST_OR_SERVER_TO_SURFACES,
  'chat.tool_call': HOST_OR_SERVER_TO_SURFACES,
  'chat.tool_result': HOST_OR_SERVER_TO_SURFACES,
  'chat.provider_context': HOST_TO_SURFACES,
  'chat.context': HOST_TO_SURFACES,
  'chat.judge_ruling': HOST_TO_SURFACES,
  'chat.note': HOST_TO_SURFACES,
  'chat.permission_request': HOST_TO_SURFACES,
  'chat.permission_expiry_update': HOST_TO_SURFACES,
  'chat.artifact': HOST_TO_SURFACES,
  'chat.tool_run_summary': HOST_TO_SURFACES,
  'chat.voice_handoff': HOST_TO_SURFACES,
  'chat.state': HOST_OR_SERVER_TO_SURFACES,
  'host.chat_facts': HOST_TO_SERVER,
  'chat.stopped': HOST_TO_SURFACES,
  'chat.running': HOST_OR_SERVER_TO_SURFACES,
  'chat.running_stop': SURFACE_TO_HOST,
  'chat.queued': HOST_OR_SERVER_TO_SURFACES,
  'chat.dequeued': HOST_OR_SERVER_TO_SURFACES,
  'chat.queue_refused': HOST_OR_SERVER_TO_SURFACES,
  'chat.branches': HOST_OR_SERVER_TO_SURFACES,
  'chat.error': HOST_OR_SERVER_TO_SURFACES,
  'host.online': SERVER_TO_SURFACES,
  'host.offline': SERVER_TO_SURFACES,
  'host.health': HOST_TO_SERVER,
  'host.unauthenticated': HOST_TO_SURFACES,
  'host.host': HOST_OR_SERVER_TO_SURFACES,
  'host.account': HOST_TO_SURFACES,
  'device.session': HOST_OR_SERVER_TO_SURFACES,
  'call.record': via('host>server', 'server>surface'),
  'call.set': via('host>server', 'server>surface'),
  'call.command': SURFACE_TO_HOST,
  'call.ack': SERVER_TO_SURFACES,
  'call.surface_gone': SERVER_TO_HOST,
  'call.take': SERVER_TO_HOST,
  'call.take.response': HOST_TO_SERVER,
  'call.release': SERVER_TO_HOST,
  'call.refused': SERVER_TO_SURFACES,
  'patch.call_switch': HOST_TO_SERVER,
  'patch.call_switch.response': SERVER_TO_HOST,
  'patch.call_action': via('host>server', 'server>host'),
  'patch.call_action.response': via('host>server', 'server>host'),
  'patch.screen_control.drive': SURFACE_TO_HOST,
  'folders.list': HOST_OR_SERVER_TO_SURFACES,
  'folders.updated': HOST_TO_SURFACES,
  'composer_draft.set': SURFACE_TO_SERVER,
  'composer_draft.clear': SURFACE_TO_SERVER,
  'composer_draft.updated': SERVER_TO_SURFACES,
  'composer_draft.cleared': SERVER_TO_SURFACES,
  'composer_draft.list': SERVER_TO_SURFACES,
  'composer_draft.attachments_changed': SERVER_TO_SURFACES,
  'composer_draft.attachments_list': SERVER_TO_SURFACES,
  'view_position.set': SURFACE_TO_SERVER,
  'view_position.updated': SERVER_TO_SURFACES,
  'list_view.set': SURFACE_TO_SERVER,
  'list_view.updated': SERVER_TO_SURFACES,
  'new_chat_draft.set': SURFACE_TO_SERVER,
  'new_chat_draft.remove': SURFACE_TO_SERVER,
  'new_chat_draft.updated': SERVER_TO_SURFACES,
  'new_chat_draft.removed': SERVER_TO_SURFACES,
  'new_chat_draft.list': SERVER_TO_SURFACES,
  'new_chat_draft.attachments_changed': SERVER_TO_SURFACES,
  'new_chat_draft.attachments_list': SERVER_TO_SURFACES,
  'tasks.state': SERVER_TO_SURFACES,
  'tasks.op': SURFACE_TO_SERVER,
  'tasks.place': SURFACE_TO_SERVER,
  'host.rename': SURFACE_TO_HOST,
  'host.removed': SERVER_TO_SURFACES,
  'signin.requested': SERVER_TO_SURFACES,
  'signin.resolved': SERVER_TO_SURFACES,
  'check.device_requested': SERVER_TO_SURFACES,
  'check.device_resolved': SERVER_TO_SURFACES,
  'host.settings': SURFACE_TO_HOST,
  'host.memory_sync': HOST_TO_SERVER,
  'host.memory_up': HOST_TO_SERVER,
  'memory.changes': SERVER_TO_HOST,
  'memories.changed': SERVER_TO_SURFACES,
  'host.component_install': SURFACE_TO_HOST,
  'host.backend_install': SURFACE_TO_HOST,
  'host.component_remove': SURFACE_TO_HOST,
  'host.component_progress': HOST_TO_SURFACES,
  'host.update': SURFACE_TO_HOST,
  'host.stage': SERVER_TO_HOST,
  'host.restarting': HOST_TO_SERVER,
  'host.update_failed': HOST_TO_SERVER,
  'host.folder_add': SURFACE_TO_HOST,
  'host.claude_mcp_remove': SURFACE_TO_HOST,
  'host.claude_mcp_save': SURFACE_TO_HOST,
  'host.folder_remove': SURFACE_TO_HOST,
  'host.trusted_folder_add': SURFACE_TO_HOST,
  'host.trusted_folder_remove': SURFACE_TO_HOST,
  'server.move.progress': SERVER_TO_SURFACES,
  'server.move.start': SERVER_TO_HOST,
  'server.endpoint': SERVER_TO_HOST,
  'settings.snapshot': SERVER_TO_HOST,
  'settings.applied': HOST_TO_SERVER,
  'settings.changed': SERVER_TO_SURFACES,
  'notifications.changed': SERVER_TO_SURFACES,
  'timers.changed': SERVER_TO_SURFACES,
  'chats.moved': SERVER_TO_SURFACES,
  'timers.request': HOST_TO_SERVER,
  'timers.response': SERVER_TO_HOST,
  'screens.request': HOST_TO_SERVER,
  'screens.response': SERVER_TO_HOST,
  'cards.changed': SERVER_TO_SURFACES,
  'settings.secret_update': HOST_TO_SERVER,
  'credential.request': HOST_TO_SERVER,
  'credential.response': SERVER_TO_HOST,
  'credential.usage_probe': HOST_TO_SERVER,
  'credential.usage_reading': SERVER_TO_HOST,
  'settings.account_signed_in': HOST_TO_SERVER,
  'host.backend_add_account': SURFACE_TO_HOST,
  'host.backend_usage_refresh': SURFACE_TO_HOST,
  'host.voice_catalog_refresh': SURFACE_TO_HOST,
  'chat.input': SURFACE_TO_HOST,
  'chat.settings': SURFACE_TO_HOST,
  'chat.permission_response': via('host>surface', 'surface>host'),
  'chat.spawn_request': SURFACE_TO_HOST,
  'chat.stop_request': SURFACE_TO_HOST,
  'chat.continue_request': SURFACE_TO_HOST,
  'chat.held_input_expired': SERVER_TO_HOST,
  'chat.host_offline_span': SERVER_TO_HOST,
  'chat.tool_cancel_request': SURFACE_TO_SERVER,
  'chat.unqueue_request': SURFACE_TO_HOST,
  'chat.resume_now_request': SURFACE_TO_HOST,
  'chat.promote_request': SURFACE_TO_HOST,
  'chat.edit_queued_request': SURFACE_TO_HOST,
  'chat.fork_request': SURFACE_TO_HOST,
  'chat.side_request': SURFACE_TO_HOST,
  'chat.branch_switch_request': SURFACE_TO_HOST,
  'chat.branch_rename_request': SURFACE_TO_HOST,
  'chat.send_back_request': SURFACE_TO_HOST,
  'chat.resume_request': SURFACE_TO_HOST,
  'chat.focus_change': SURFACE_TO_HOST,
  'chat.question_activity': SURFACE_TO_HOST,
  'chat.pin_request': SURFACE_TO_HOST,
  'meeting.control_request': SURFACE_TO_HOST,
  'meeting.get_request': SURFACE_TO_HOST,
  'meeting.audio_retry_request': SURFACE_TO_HOST,
  'meeting.audio': SURFACE_TO_HOST,
  'meeting.action_request': SURFACE_TO_HOST,
  'meeting.notes_request': SURFACE_TO_HOST,
  'meeting.my_notes_request': SURFACE_TO_HOST,
  'meeting.writeup_request': SURFACE_TO_HOST,
  'meeting.research_request': SURFACE_TO_HOST,
  'meeting.state': HOST_TO_SURFACES,
  'chat.archive_request': SURFACE_TO_HOST,
  'chat.disable_request': SERVER_TO_HOST,
  'chat.rotate_request': SERVER_TO_HOST,
  'manager.finished_run': SERVER_TO_HOST,
  'manager.finished_result': HOST_TO_SERVER,
  'chat.snooze_request': SURFACE_TO_HOST,
  'chat.snooze_back_clear_request': SURFACE_TO_HOST,
  'chat.report_seen_request': SERVER_TO_HOST,
  'reports.state': SERVER_TO_SURFACES,
  'chat.hide_request': SURFACE_TO_HOST,
  'chat.delete_request': SERVER_TO_HOST,
  'chat.goal_request': SERVER_TO_HOST,
  'chat.todos_request': SERVER_TO_HOST,
  'chat.decision_request': SERVER_TO_HOST,
  'chat.rename_request': SERVER_TO_HOST,
  'chat.trust_folder_request': SERVER_TO_HOST,
  'chat.level_undo': SERVER_TO_HOST,
  'chat.untrust_folder_request': SERVER_TO_HOST,
  'chat.reminder_request': SERVER_TO_HOST,
  'chat.loop_request': SERVER_TO_HOST,
  'chat.model_request': SURFACE_TO_HOST,
  'chat.handoff_recover_request': SURFACE_TO_HOST,
  'chat.account_request': SURFACE_TO_HOST,
  'chat.effort_request': SURFACE_TO_HOST,
  'patch.browser_view.frame': HOST_TO_SURFACES,
  'patch.browser_view.watch': SURFACE_TO_HOST,
  'patch.browser_view.status': HOST_TO_SURFACES,
  'patch.browser_view.stop': SURFACE_TO_HOST,
  'patch.browser_handoff.state': HOST_TO_SURFACES,
  'patch.browser_handoff.input': SURFACE_TO_HOST,
  'patch.browser_handoff.control': SURFACE_TO_HOST,
  'patch.browser_view.input': SURFACE_TO_HOST,
  'patch.browser_view.drive': SURFACE_TO_HOST,
  'patch.browser_view.open': SURFACE_TO_HOST,
  'patch.browser_view.clipboard': HOST_TO_SURFACES,
  'patch.browser_view.form': HOST_TO_SURFACES,
  'surface.heartbeat': SURFACE_TO_SERVER,
  'surface.heartbeat_ack': SERVER_TO_SURFACES,
  'surface.foregrounded': SURFACE_TO_SERVER,
  'surface.speech_engines': SURFACE_TO_SERVER,
  'surface.input': SURFACE_TO_SERVER,
  'surface.backgrounded': SURFACE_TO_SERVER,
  'patch.peek.request': via('host>server', 'surface>host'),
  'patch.peek.response': SERVER_TO_HOST,
  'patch.send_to': via('host>server', 'surface>host'),
  'patch.send_to.response': via('host>server', 'server>host'),
  'patch.reply.request': HOST_TO_SERVER,
  'patch.reply.response': SERVER_TO_HOST,
  'patch.spawn': { ...via('host>server', 'surface>host', 'server>host'), hostId: 'target' },
  'patch.spawn.response': via('host>server', 'server>host'),
  'patch.history.request': HOST_TO_SERVER,
  'patch.history.response': SERVER_TO_HOST,
  'patch.host_log.request': HOST_TO_SERVER,
  'patch.host_log.response': SERVER_TO_HOST,
  'patch.list_chats.request': HOST_TO_SERVER,
  'patch.list_chats.response': SERVER_TO_HOST,
  'patch.search_chats.request': HOST_TO_SERVER,
  'patch.search_chats.response': SERVER_TO_HOST,
  'patch.activity.request': HOST_TO_SERVER,
  'patch.activity.response': SERVER_TO_HOST,
  'patch.browser_use.request': SERVER_TO_HOST,
  'patch.browser_use.response': HOST_TO_SERVER,
  'patch.screen_control.request': SERVER_TO_HOST,
  'patch.stop': HOST_TO_SERVER,
  'patch.stop.response': SERVER_TO_HOST,
  'patch.snooze': HOST_TO_SERVER,
  'patch.snooze.response': SERVER_TO_HOST,
  'patch.job_create': UNSENT,
  'patch.job_update': UNSENT,
  'patch.job_delete': UNSENT,
  'patch.job_toggle': UNSENT,
  'patch.jobs.request': HOST_TO_SERVER,
  'patch.jobs.run.request': HOST_TO_SERVER,
  'patch.jobs.response': SERVER_TO_HOST,
  'patch.webhooks.request': HOST_TO_SERVER,
  'patch.webhooks.response': SERVER_TO_HOST,
  'patch.goal_draft.request': SERVER_TO_HOST,
  'patch.goal_draft.response': HOST_TO_SERVER,
  'patch.background_task_stats.request': SERVER_TO_HOST,
  'patch.background_task_stats.response': HOST_TO_SERVER,
  'patch.delegate_control.request': SERVER_TO_HOST,
  'patch.delegate_control.response': HOST_TO_SERVER,
  'patch.watch_checkin.request': SERVER_TO_HOST,
  'patch.watch_checkin.response': HOST_TO_SERVER,
  'patch.watch_output.request': SERVER_TO_HOST,
  'patch.watch_output.response': HOST_TO_SERVER,
  'host.queue_input': HOST_TO_SERVER,
  'chat.turn_started': HOST_TO_SERVER,
  'chat.turn_ended': HOST_TO_SERVER,
  'host.record_import': HOST_TO_SERVER,
  'host.record_import_ack': SERVER_TO_HOST,
  'host.outbox': HOST_TO_SERVER,
  'host.outbox_ack': SERVER_TO_HOST,
  'host.inbox': SERVER_TO_HOST,
  'host.inbox_ack': HOST_TO_SERVER,
  'chat.history_request': SURFACE_TO_SERVER,
  'chat.history': SERVER_TO_SURFACES,
  'feed.resume': SURFACE_TO_SERVER,
  'feed.follow': SURFACE_TO_SERVER,
  'feed.reset': SERVER_TO_SURFACES,
  'host.reconciled': SERVER_TO_HOST,
  'chat.moved': SERVER_TO_HOST,
  'chat.queue_held': SERVER_TO_HOST,
  'patch.skills.request': SERVER_TO_HOST,
  'patch.skills.response': HOST_TO_SERVER,
  'patch.models.request': SERVER_TO_HOST,
  'patch.models.response': HOST_TO_SERVER,
  'patch.backends.request': SERVER_TO_HOST,
  'patch.backends.response': HOST_TO_SERVER,
  'patch.recurrence.translate.request': SERVER_TO_HOST,
  'patch.recurrence.translate.response': HOST_TO_SERVER,
  'patch.folders.browse.request': SERVER_TO_HOST,
  'patch.folders.browse.response': HOST_TO_SERVER,
  'patch.session_history.request': SERVER_TO_HOST,
  'patch.session_history.response': HOST_TO_SERVER,
  'patch.host_files.request': SERVER_TO_HOST,
  'patch.host_files.response': HOST_TO_SERVER,
  'patch.host_files.open': SURFACE_TO_HOST,
  'patch.mcp_app.request': SERVER_TO_HOST,
  'patch.mcp_app.response': HOST_TO_SERVER,
  'patch.voiceprint.request': SERVER_TO_HOST,
  'patch.voiceprint.response': HOST_TO_SERVER,
  'patch.host_search.request': SURFACE_TO_HOST,
  'patch.host_search.cancel': SURFACE_TO_HOST,
  'patch.host_search.close': SURFACE_TO_HOST,
  'patch.host_file_changed': HOST_TO_SURFACES,
  'patch.host_file_activity': HOST_TO_SURFACES,
  'patch.host_search.result': HOST_TO_SURFACES,
  'patch.host_search.done': HOST_TO_SURFACES,
  'patch.blob.request': SERVER_TO_HOST,
  'patch.blob.response': HOST_TO_SERVER,
  'patch.tts.request': SERVER_TO_HOST,
  'patch.tts.response': HOST_TO_SERVER,
  'patch.aws_profile_check.request': SERVER_TO_HOST,
  'patch.aws_profile_check.response': HOST_TO_SERVER,
  'host.account_spend': HOST_TO_SERVER,
  'patch.terminal.open': SURFACE_TO_HOST,
  'patch.terminal.input': SURFACE_TO_HOST,
  'patch.terminal.signal': SURFACE_TO_HOST,
  'patch.terminal.close': SURFACE_TO_HOST,
  'patch.terminal.resize': SURFACE_TO_HOST,
  'patch.terminal.ready': HOST_TO_SURFACES,
  'patch.terminal.output': HOST_TO_SURFACES,
  'patch.terminal.command-exit': HOST_TO_SURFACES,
  'patch.terminal.exit': HOST_OR_SERVER_TO_SURFACES,
  'patch.terminal.error': HOST_OR_SERVER_TO_SURFACES,
  'web_bot_auth.sign_request': HOST_TO_SERVER,
  'web_bot_auth.sign_response': SERVER_TO_HOST,
  'patch.audio_relay.open': SERVER_TO_HOST,
  'patch.audio_relay.ready': HOST_TO_SERVER,
  'patch.audio_relay.frame': via('host>server', 'server>host'),
  'patch.audio_relay.close': via('host>server', 'server>host'),
  'patch.audio_relay.error': HOST_TO_SERVER,
  'job.exec_request': SERVER_TO_HOST,
  'job.exec_result': HOST_TO_SERVER,
  'host.wake_request': SERVER_TO_HOST,
  'host.wake_result': HOST_TO_SERVER,
  'hook.check_request': SERVER_TO_HOST,
  'hook.check_result': HOST_TO_SERVER,
  'hook.agent_response_check_request': HOST_TO_SERVER,
  'hook.agent_response_outcome': SERVER_TO_HOST,
  'patch.voice_note.transcribe_request': SERVER_TO_HOST,
  'patch.voice_note.transcribe_response': HOST_TO_SERVER,
  'patch.voice.turn_check_request': SERVER_TO_HOST,
  'patch.voice.turn_check_response': HOST_TO_SERVER,
  'patch.voice.direct_transcribe_request': SERVER_TO_HOST,
  'patch.voice.direct_transcribe_response': HOST_TO_SERVER,
  'patch.voice.direct_speak_request': SERVER_TO_HOST,
  'patch.voice.direct_speak_response': HOST_TO_SERVER,
  'patch.voice.direct_speak_chunk': HOST_TO_SERVER,
  'patch.voice.direct_speak_cancel': SERVER_TO_HOST,
  'patch.voice.direct_flux_open': SERVER_TO_HOST,
  'patch.voice.direct_flux_audio': SERVER_TO_HOST,
  'patch.voice.direct_flux_close': via('host>server', 'server>host'),
  'patch.voice.direct_flux_event': HOST_TO_SERVER,
  'patch.voice.direct_flux_closed': HOST_TO_SERVER,
  'patch.voice.direct_call_start': SERVER_TO_HOST,
  'patch.voice.direct_call_timing': SERVER_TO_HOST,
  'patch.voice.direct_call_reading': SERVER_TO_HOST,
  'patch.voice.direct_call_end': SERVER_TO_HOST,
  'patch.attachment.store_request': SERVER_TO_HOST,
  'patch.attachment.store_response': HOST_TO_SERVER,
  'patch.attachment.delete_request': SERVER_TO_HOST,
  'patch.attachment.delete_response': HOST_TO_SERVER,
  'patch.artifact.publish_request': HOST_TO_SERVER,
  'patch.artifact.publish_response': SERVER_TO_HOST,
  'patch.pad.request': HOST_TO_SERVER,
  'patch.pad.response': SERVER_TO_HOST,
  'patch.accounts.request': HOST_TO_SERVER,
  'patch.accounts.response': SERVER_TO_HOST,
  'patch.api.request': HOST_TO_SERVER,
  'patch.api.response': SERVER_TO_HOST,
  'patch.events.subscribe': HOST_TO_SERVER,
  'patch.events.unsubscribe': HOST_TO_SERVER,
  'patch.events.event': SERVER_TO_HOST,
  notify: HOST_OR_SERVER_TO_SURFACES,
  'patch.call': HOST_TO_SERVER,
  // The server passes it to phones itself, after its checks.
  'phone.control': via('host>server', 'server>surface'),
  'voice.result': HOST_TO_SERVER,
  'chat.call_request': SERVER_TO_HOST,
  'chat.speak': SERVER_TO_SURFACES,
  'device.log_request': SERVER_TO_SURFACES,
  'patch.diag.inject_permission': SERVER_TO_HOST,
  'patch.diag.voice_inject': SERVER_TO_HOST,
  hello: via('host>server', 'surface>server'),
  ack: via('host>server', 'surface>host'),
  'pairing.nonce': UNSENT,
  'pairing.signed_credential': UNSENT,
  'auth.revoked': SERVER_TO_SURFACES,
  'auth.expired': SERVER_TO_SURFACES,
  'auth.challenge': SERVER_TO_SURFACES,
  'auth.proof': SURFACE_TO_SERVER,
  'auth.ok': SERVER_TO_SURFACES,
} as const satisfies Record<WireEventType, WireDirection>;

function routesOf(type: WireEventType): readonly WireRoute[] {
  const direction: WireDirection = EVENT_DIRECTIONS[type];
  return direction.routes;
}

/** May `party` put a frame of this type on a socket? */
export function sentBy(party: WireParty, type: WireEventType): boolean {
  return routesOf(type).some((route) => route.startsWith(`${party}>`));
}

/** Is a frame of this type ever delivered to `party`? */
export function sentTo(party: WireParty, type: WireEventType): boolean {
  return routesOf(type).some((route) => route.endsWith(`>${party}`));
}

/** Does the server pass a host's frame of this type on to surfaces? */
export function relayedToSurfaces(type: WireEventType): boolean {
  return routesOf(type).includes('host>surface');
}

/** Must a host-sent frame of this type name its sender in `hostId`? */
export function hostIdNamesSender(type: WireEventType): boolean {
  const direction: WireDirection = EVENT_DIRECTIONS[type];
  return direction.hostId !== 'target';
}

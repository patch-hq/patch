import type { WireEvent } from '@patch/wire';
import type { ChatState } from '../../chat-state.js';
import { forSurfaces, onSurfaceTrack } from '../../surface-entry.js';
import type { HostFrameVerdict } from '../../host-link.js';
import type { HostIngest } from '../../host-ingest.js';
import type { ChatHistory } from '../history.js';
import type { HostPresence } from '../host-presence.js';
import type { HostReports } from '../host-reports.js';
import type { CallRelay } from '../call-relay.js';
import type { CallSwitcher } from '../call-switch.js';
import type { TerminalRoutes } from '../terminal-routes.js';
import { fanOut, type FanOutDeps } from './fan-out.js';
import { NEVER_RELAYED } from './never-relayed.js';
import { aboutSubagent } from '../../subagent-frames.js';

type FrameType = WireEvent['type'];

/** Runs before the record sees a frame. `consumed` ends it here. */
type Intake<T extends FrameType> = (
  event: Extract<WireEvent, { type: T }>,
  fromHostId: string | null,
) => 'consumed' | void;
type IntakeTable = { [T in FrameType]?: Intake<T> };

/** Runs on a frame about to reach surfaces: remembers what late joiners need and returns what surfaces are shown. */
type Shape<T extends FrameType> = (event: Extract<WireEvent, { type: T }>) => WireEvent;
type ShapeTable = { [T in FrameType]?: Shape<T> };

export interface HostFramesDeps extends FanOutDeps {
  chatState: Pick<ChatState, 'held' | 'withReadSeq' | 'observe'>;
  ingest?: Pick<HostIngest, 'record'>;
  presence: Pick<HostPresence, 'heardFrom' | 'recordReturn' | 'restarting'>;
  calls: Pick<CallRelay, 'fromHost'>;
  callSwitcher: Pick<CallSwitcher, 'fromHost'>;
  reports: Pick<HostReports, 'noteHost' | 'noteFolders' | 'noteAccount'>;
  terminals: Pick<TerminalRoutes, 'closeSession' | 'takeSearch'>;
  history: Pick<ChatHistory, 'noteRunning' | 'noteDelta' | 'noteRecorded' | 'divert'>;
}

/** Every frame a host sends, in the order it is dealt with: intake, the record, shaping, delivery. */
export class HostFrames {
  private readonly intake: IntakeTable;
  private readonly shape: ShapeTable;

  constructor(private readonly deps: HostFramesDeps) {
    const { presence, calls, reports, terminals, history, chatState, logger } = deps;
    const relayCalls = (
      event: Extract<WireEvent, { type: 'call.record' | 'call.set' }>,
      from: string | null,
    ): 'consumed' => {
      if (from === null)
        logger.error({ type: event.type }, 'a call event arrived without a sending host; dropped');
      else calls.fromHost(from, event);
      return 'consumed';
    };
    const callMoves = (event: WireEvent, from: string | null): 'consumed' => {
      if (from === null) {
        logger.error({ type: event.type }, 'a call event arrived without a sending host; dropped');
      } else {
        deps.callSwitcher
          .fromHost(event, from)
          .catch((err: Error) =>
            logger.error({ err: err.message, type: event.type, from }, 'calls: a move failed'),
          );
      }
      return 'consumed';
    };
    this.intake = {
      'patch.call_switch': callMoves,
      'call.take.response': callMoves,
      'patch.call_action': callMoves,
      'patch.call_action.response': callMoves,
      'call.record': (event, from) => relayCalls(event, from),
      'call.set': (event, from) => relayCalls(event, from),
      'host.chat_facts': (event) => {
        if (event.complete === true) presence.recordReturn(event.hostId);
      },
      'host.restarting': (event, from) => {
        // Only a host can say it is going, and only for itself.
        if (from !== event.hostId) {
          logger.error(
            { hostId: event.hostId, from, reason: event.reason },
            'a restart was announced for a host other than the sender; dropped',
          );
          return 'consumed';
        }
        logger.info({ hostId: from, reason: event.reason }, 'host announced a restart');
        presence.restarting(event.hostId, event.reason);
        return 'consumed';
      },
      // A host rolled an update back: its own record of why, visible at error, not for surfaces.
      'host.update_failed': (event) => {
        logger.error(
          {
            hostId: event.hostId,
            from: event.from,
            to: event.to,
            at: event.at,
            reason: event.reason,
          },
          'host update rolled back: the new version did not come up healthy',
        );
        return 'consumed';
      },
    };
    this.shape = {
      'patch.terminal.exit': (event) => {
        terminals.closeSession(event.sessionId);
        return event;
      },
      'patch.host_search.done': (event) => {
        terminals.takeSearch(event.searchId);
        return event;
      },
      'host.host': (event) => reports.noteHost(event),
      'folders.list': (event) => {
        reports.noteFolders(event);
        return event;
      },
      'folders.updated': (event) => {
        reports.noteFolders(event);
        return event;
      },
      // The status is the server's (spec/12 § Chat status): the mirror already derived it from this frame.
      'chat.state': (event) => {
        const row = chatState.held(event.chatId);
        const chatStatus = row?.chatStatus;
        let shaped = event;
        if (chatStatus) shaped = { ...shaped, chatStatus };
        if (row?.feedPos !== undefined) shaped = { ...shaped, feedPos: row.feedPos };
        // A host never knows the read mark: the server's replaces anything it sent.
        const { readSeq: _fromHost, ...rest } = shaped;
        void _fromHost;
        const readSeq = row ? chatState.withReadSeq(row).readSeq : undefined;
        shaped = { ...rest, ...(readSeq !== undefined ? { readSeq } : {}) };
        if (row?.continuedFrom !== undefined)
          shaped = { ...shaped, continuedFrom: row.continuedFrom };
        if (row?.continuedIn !== undefined) shaped = { ...shaped, continuedIn: row.continuedIn };
        return shaped;
      },
      'chat.running': (event) => {
        history.noteRunning(event);
        return event;
      },
      'chat.message_delta': (event) => {
        history.noteDelta(event);
        return event;
      },
      'chat.message': (event) => {
        history.noteRecorded(event.chatId, event.seq);
        return event;
      },
      'chat.error': (event) => {
        if (event.seq !== undefined) history.noteRecorded(event.chatId, event.seq);
        return event;
      },
      // The mirror observes the host link before this runs, so it already holds the link a job made.
      'chat.spawned': (event) => {
        const row = chatState.held(event.chatId);
        let shaped = event;
        if (row?.feedPos !== undefined) shaped = { ...shaped, feedPos: row.feedPos };
        if (row?.jobId) shaped = { ...shaped, jobId: row.jobId };
        return shaped;
      },
      'host.account': (event) => {
        reports.noteAccount(event);
        return event;
      },
    };
  }

  /**
   * The server is the log of record (spec/01 § Message log): a finished event is
   * written before anything is broadcast. A resend the record holds is not
   * broadcast again, and one that contradicts it is refused, which the link
   * answers by not acknowledging it. Settles when the record has answered.
   */
  readonly handle = (
    sent: WireEvent,
    fromHostId: string | null,
  ): HostFrameVerdict | Promise<HostFrameVerdict> => {
    const { deps } = this;
    const event = this.branched(sent);
    if (fromHostId !== null) deps.presence.heardFrom(fromHostId);
    const intake = this.intake[event.type] as
      | ((e: WireEvent, from: string | null) => 'consumed' | void)
      | undefined;
    if (intake?.(event, fromHostId) === 'consumed') return;
    if (!deps.ingest) return this.show(event);
    // The row's write gives it its place in the feed, which a `chat.state` is shown with.
    return Promise.all([deps.ingest.record(event), deps.chatState.observe(event)]).then(
      ([result]) => {
        if (result.verdict === 'refused') return 'refused';
        if (result.broadcast) this.show(event);
      },
    );
  };

  /** A host from before every request named its branch leaves it off a request on the chat's active one. */
  private branched(event: WireEvent): WireEvent {
    if (event.type !== 'chat.permission_request' || event.branchId !== undefined) return event;
    const row = this.deps.chatState.held(event.chatId);
    return row === undefined ? event : { ...event, branchId: row.activeBranchId };
  }

  private show(event: WireEvent): void {
    const active = this.deps.chatState.held(
      (event as { chatId?: string }).chatId ?? '',
    )?.activeBranchId;
    const surfaceEvent = forSurfaces(active === undefined ? event : onSurfaceTrack(event, active));
    if (NEVER_RELAYED.has(surfaceEvent.type)) return;
    const shape = this.shape[surfaceEvent.type] as ((e: WireEvent) => WireEvent) | undefined;
    fanOut(
      this.deps,
      shape ? shape(surfaceEvent) : surfaceEvent,
      aboutSubagent(this.deps.chatState, surfaceEvent),
    );
  }
}

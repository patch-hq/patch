import type { JSX } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { errorCopy } from '@patch/wire';
import { isLogged, loggedOf } from '@patch/wire/rows';
import {
  type ChatEventEntry,
  hostNameOf,
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
  usePreference,
} from '@patch/client';
import { PermissionDiff } from '../../files/PermissionDiff.js';
import { useUiStore } from '../../stores/uiStore.js';
import { SCREEN_CONTROL_TOOL, ScreenControlCardBody } from './ScreenControlCard.js';
import { getActiveWs } from '../../api/ws.js';
import { rendererFor } from './tools/toolRenderers.js';
import {
  EMPTY_TIMELINE,
  PendingApprovalCountContext,
  matchesPermission,
} from './timelineShared.js';

/** The one key each answer carries: the chip on its button and the keyboard handler both read this. */
const PERMISSION_KEYS = { approve: '1', session: '2', deny: '3', all: '4', bypass: '5' } as const;

function KeyChip({ k }: { k: string }): JSX.Element {
  return <span className="kbd-hint">{k}</span>;
}

/** The shell command a Bash-style permission request is asking to run. */
function permissionCommand(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const command = (args as { command?: unknown }).command;
  return typeof command === 'string' && command.length > 0 ? command : undefined;
}

/** Where an approved request's tool call has got to. */
export function approvedRunState(
  timeline: readonly ChatEventEntry[],
  perm: ChatEventEntry & { seq: number },
): 'running' | 'done' | 'failed' | null {
  const permission = { tool: perm.tool, args: perm.toolArgs };
  const call = loggedOf(timeline).find(
    (e) => e.kind === 'tool_call' && e.seq > perm.seq && matchesPermission(e, permission),
  );
  if (!call) return null;
  const result = timeline.find((e) => e.kind === 'tool_result' && e.callId === call.callId);
  if (!result) return 'running';
  return result.toolIsError === true ? 'failed' : 'done';
}

export function PermissionCard({
  entry,
  chatId,
  onPermission: answer,
  onApproveAll,
}: {
  entry: ChatEventEntry;
  chatId: string;
  onPermission(
    requestId: string,
    approve: boolean,
    answers?: Record<string, string>,
    sessionAllow?: boolean,
    reason?: string,
  ): void;
  onApproveAll(): void;
}): JSX.Element {
  const isScreen = entry.tool === SCREEN_CONTROL_TOOL;
  const computerUseOn = usePreference((p) => p.experimentalComputerUse);
  const updatePreferences = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  // Approving Screen control is how the account turns Computer use on (design/screen-first-use).
  function onPermission(
    requestId: string,
    approve: boolean,
    answers?: Record<string, string>,
    sessionAllow?: boolean,
    reason?: string,
  ): void {
    answer(requestId, approve, answers, sessionAllow, reason);
    if (isScreen && approve && !computerUseOn) {
      void updatePreferences({ experimentalComputerUse: true }).catch((e: Error) =>
        pushError(errorCopy.failed('update'), { detail: e }),
      );
    }
  }
  // Plan Mode the agent entered itself (`EnterPlanMode`) gates every call.
  const permissionMode = useChatStore((s) => s.chats[chatId]?.permissionMode);
  const showBypassEscape = permissionMode === 'plan';
  // Under bypass every tool call is already allowed, so a card is only raised for a safety check.
  const storedForHost = rendererFor(entry.tool)?.allowStoredForHost === true;
  const namesHost = rendererFor(entry.tool)?.allowNamesHost === true;
  const hostId = useChatStore((st) => st.chats[chatId]?.hostId ?? '');
  const hostName = usePresenceStore((st) => hostNameOf(st.hosts[hostId], hostId).trim());
  const offerSessionAllow = storedForHost || permissionMode !== 'bypassPermissions';
  function approveAndResumeBypass(requestId: string): void {
    onPermission(requestId, true);
    getActiveWs()?.send({ type: 'chat.settings', chatId, permissionMode: 'bypassPermissions' });
  }
  // The number keys fire only while the card is focused.
  const resolved = entry.permissionResolved;
  // After approval the card is the only thing on screen for this command until it finishes, so it follows the matching tool call.
  const runState = useChatStore((s) =>
    resolved === 'approve' && !entry.permissionCancelled && isLogged(entry)
      ? approvedRunState(s.timelines[chatId] ?? EMPTY_TIMELINE, entry)
      : null,
  );
  const pendingApprovalCount = useContext(PendingApprovalCountContext);
  const cardRef = useRef<HTMLDivElement>(null);
  // Auto-focus the card the moment a permission is shown so the number chords fire immediately.
  useEffect(() => {
    if (!resolved && entry.requestId) {
      cardRef.current?.focus();
    }
  }, [resolved, entry.requestId]);
  const [denying, setDenying] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  const offerAll = pendingApprovalCount > 1;
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (!entry.requestId || resolved) return;
    // Typing a reason must not fire the number shortcuts.
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    const id = entry.requestId;
    const action: (() => void) | undefined = {
      [PERMISSION_KEYS.approve]: () => onPermission(id, true),
      [PERMISSION_KEYS.session]: offerSessionAllow
        ? () => onPermission(id, true, undefined, true)
        : undefined,
      [PERMISSION_KEYS.deny]: () => setDenying(true),
      [PERMISSION_KEYS.all]: offerAll ? onApproveAll : undefined,
      [PERMISSION_KEYS.bypass]: showBypassEscape ? () => approveAndResumeBypass(id) : undefined,
    }[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  }
  return (
    <div
      ref={cardRef}
      className={`permission${resolved ? ` resolved resolved-${resolved}` : ''}`}
      data-testid="permission"
      data-resolved={resolved ?? undefined}
      tabIndex={resolved ? -1 : 0}
      onKeyDown={onKeyDown}
      role="group"
      aria-label="permission request"
    >
      {isScreen ? (
        <ScreenControlCardBody entry={entry} chatId={chatId} hostId={hostId} hostName={hostName} />
      ) : (
        <p>
          <strong>{entry.tool}</strong>
          {entry.permissionDescription ? ` — ${entry.permissionDescription}` : ''}
        </p>
      )}
      {resolved ? null : <PermissionDiff chatId={chatId} tool={entry.tool} args={entry.toolArgs} />}
      {permissionCommand(entry.toolArgs) !== undefined ? (
        <pre className="permission-command" data-testid="permission-command">
          {permissionCommand(entry.toolArgs)}
        </pre>
      ) : null}
      {entry.requestId && !resolved && denying ? (
        <form
          className="permission-reason"
          data-testid="permission-reason-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (entry.requestId)
              onPermission(entry.requestId, false, undefined, undefined, denyReason.trim());
          }}
        >
          <input
            type="text"
            autoFocus
            data-testid="permission-reason-input"
            placeholder="Tell Claude why (optional)"
            value={denyReason}
            onChange={(e) => setDenyReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setDenying(false);
              }
            }}
          />
          <button type="submit" data-testid="permission-deny-confirm">
            Deny
          </button>
          <button type="button" onClick={() => setDenying(false)}>
            Cancel
          </button>
        </form>
      ) : null}
      {entry.requestId && !resolved && !denying ? (
        <div className="permission-buttons">
          <button
            type="button"
            onClick={() => entry.requestId && onPermission(entry.requestId, true)}
          >
            Approve <KeyChip k={PERMISSION_KEYS.approve} />
          </button>
          {offerAll ? (
            <button
              type="button"
              data-testid="permission-approve-all"
              onClick={() => onApproveAll()}
            >
              Approve all outstanding <KeyChip k={PERMISSION_KEYS.all} />
            </button>
          ) : null}
          {offerSessionAllow ? (
            <button
              type="button"
              data-testid="permission-approve-session"
              onClick={() =>
                entry.requestId && onPermission(entry.requestId, true, undefined, true)
              }
            >
              {/* 'Computer use' and 'Screen control' (the host's COMPUTER_USE_TOOL and SCREEN_CONTROL_TOOL): the third option is stored for the host, not the session. */}
              {storedForHost
                ? namesHost && hostName
                  ? `Always allow on ${hostName}`
                  : 'Always allow'
                : `Yes, allow all ${entry.tool ?? 'tools'} during this session`}{' '}
              <KeyChip k={PERMISSION_KEYS.session} />
            </button>
          ) : null}
          <button type="button" data-testid="permission-deny" onClick={() => setDenying(true)}>
            Deny <KeyChip k={PERMISSION_KEYS.deny} />
          </button>
          {showBypassEscape ? (
            <button
              type="button"
              className="permission-bypass-escape"
              data-testid="permission-approve-resume-bypass"
              onClick={() => entry.requestId && approveAndResumeBypass(entry.requestId)}
            >
              Approve &amp; resume bypass <KeyChip k={PERMISSION_KEYS.bypass} />
            </button>
          ) : null}
        </div>
      ) : null}
      {resolved && !isScreen ? (
        <p
          className="permission-outcome"
          data-testid="permission-outcome"
          data-state={resolved === 'approve' && !entry.permissionCancelled ? 'ok' : undefined}
        >
          {resolved === 'approve'
            ? entry.permissionCancelled
              ? 'Not run: the turn was stopped before your approval arrived'
              : runState === 'running'
                ? 'Approved · running'
                : runState === 'done'
                  ? 'Approved · done'
                  : runState === 'failed'
                    ? 'Approved · failed'
                    : 'Approved'
            : 'Denied'}
        </p>
      ) : null}
    </div>
  );
}

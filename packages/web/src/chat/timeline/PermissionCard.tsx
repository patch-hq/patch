import type { JSX } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { useChatStore } from '../../stores/chatStore.js';
import { getActiveWs } from '../../api/ws.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { rendererFor } from './tools/toolRenderers.js';
import {
  EMPTY_TIMELINE,
  PendingApprovalCountContext,
  matchesPermission,
} from './timelineShared.js';

/** The shell command a Bash-style permission request is asking to run. */
function permissionCommand(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const command = (args as { command?: unknown }).command;
  return typeof command === 'string' && command.length > 0 ? command : undefined;
}

/**
 * Where an approved request's tool call has got to. The permission entry carries
 * no call id, so the call is the first later one for the same tool with the same
 * arguments. `null` until that call has arrived.
 */
export function approvedRunState(
  timeline: readonly ChatEventEntry[],
  perm: ChatEventEntry,
): 'running' | 'done' | 'failed' | null {
  const permission = { tool: perm.tool, args: perm.toolArgs };
  const call = timeline.find(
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
  onPermission,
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
  // Plan Mode the agent entered itself (`EnterPlanMode`) gates every call: offer approving this one and dropping back to bypass in one click.
  const permissionMode = useChatStore((s) => s.chats[chatId]?.permissionMode);
  const showBypassEscape = permissionMode === 'plan';
  // Under bypass every tool call is already allowed, so a card is only raised
  // for a safety check (e.g. a delete) that a session-wide allow rule does not
  // silence. "Allow all <tool>" would promise something it cannot deliver.
  // Computer use is stored for the host, not the session, so it stays.
  const storedForHost = rendererFor(entry.tool)?.allowStoredForHost === true;
  const offerSessionAllow = storedForHost || permissionMode !== 'bypassPermissions';
  function approveAndResumeBypass(requestId: string): void {
    onPermission(requestId, true);
    getActiveWs()?.send({ type: 'chat.settings', chatId, permissionMode: 'bypassPermissions' });
  }
  // 1 / 2 / 3 fire only while the card is focused. `2` approves every outstanding request, but is drawn only when there is more than one to sweep.
  const resolved = entry.permissionResolved;
  // After approval the card is the only thing on screen for this command until
  // it finishes, so it follows the matching tool call: running, then done or failed.
  const runState = useChatStore((s) =>
    resolved === 'approve' && !entry.permissionCancelled
      ? approvedRunState(s.timelines[chatId] ?? EMPTY_TIMELINE, entry)
      : null,
  );
  const pendingApprovalCount = useContext(PendingApprovalCountContext);
  const cardRef = useRef<HTMLDivElement>(null);
  // Auto-focus the card the moment a permission is shown so the documented
  // `1` / `2` / `3` chords (spec/14 ## Keyboard shortcuts → "Permission shown")
  // fire immediately — the user shouldn't have to click into the card first.
  // Mirrors Claude Code's behaviour. Re-focus is keyed on the requestId so a
  // fresh request re-grabs focus; once resolved we release it.
  useEffect(() => {
    if (!resolved && entry.requestId) {
      cardRef.current?.focus();
    }
  }, [resolved, entry.requestId]);
  const [denying, setDenying] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (!entry.requestId || resolved) return;
    // Typing a reason must not fire the 1/2/3/s shortcuts.
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === '1') {
      e.preventDefault();
      onPermission(entry.requestId, true);
      return;
    }
    if (e.key === '2') {
      e.preventDefault();
      onApproveAll();
      return;
    }
    if (e.key === '3') {
      e.preventDefault();
      setDenying(true);
      return;
    }
    if (e.key === 's' && offerSessionAllow && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onPermission(entry.requestId, true, undefined, true);
      return;
    }
    if (e.key === '4' && showBypassEscape) {
      e.preventDefault();
      approveAndResumeBypass(entry.requestId);
    }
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
      <p>
        <strong>{entry.tool}</strong>
        {entry.permissionDescription ? ` — ${entry.permissionDescription}` : ''}
      </p>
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
            Approve <span className="kbd-hint">1</span>
          </button>
          {pendingApprovalCount > 1 ? (
            <button
              type="button"
              data-testid="permission-approve-all"
              onClick={() => onApproveAll()}
            >
              Approve all outstanding <span className="kbd-hint">2</span>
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
              {/* 'Computer use' is COMPUTER_USE_TOOL in the daemon's chatRunner.ts: its
                third option is stored for the host, not the session. */}
              {storedForHost
                ? 'Always allow'
                : `Yes, allow all ${entry.tool ?? 'tools'} during this session`}{' '}
              <span className="kbd-hint">s</span>
            </button>
          ) : null}
          <button type="button" data-testid="permission-deny" onClick={() => setDenying(true)}>
            Deny <span className="kbd-hint">3</span>
          </button>
          {showBypassEscape ? (
            <button
              type="button"
              className="permission-bypass-escape"
              data-testid="permission-approve-resume-bypass"
              onClick={() => entry.requestId && approveAndResumeBypass(entry.requestId)}
            >
              Approve &amp; resume bypass <span className="kbd-hint">4</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {resolved ? (
        <p className="permission-outcome" data-testid="permission-outcome">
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

// Settings → Chats → Cleanup → "Session history stored": how much provider session data a host keeps for its
// chats, and "Clear…" to remove it by scope (spec/02 § Session history). One row per online host.

import React from 'react';
import { Pressable, Text } from 'react-native';
import {
  hostNameOf,
  scopeBytes,
  SESSION_HISTORY_SCOPES,
  sessionHistoryResultText,
  sessionHistorySub,
  useSessionHistory,
  usePresenceStore,
} from '@patch/client';
import { formatBytes, type SessionHistoryCleared, type SessionHistoryScope } from '@patch/wire';
import { api } from '../../api/rest';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Dialog } from '../ui/Dialog';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { Row } from '../ui/Row';
import { NoticeRow } from './hostText';
import { ErrorLine, SettingsButton } from './ui';

function ClearDialog({
  hostId,
  sizes,
  clear,
  onClose,
}: {
  hostId: string;
  sizes: Parameters<typeof scopeBytes>[0];
  clear: (scope: SessionHistoryScope) => Promise<SessionHistoryCleared>;
  onClose: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const [scope, setScope] = React.useState<SessionHistoryScope>('archived');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<SessionHistoryCleared | null>(null);
  const run = (): void => {
    setBusy(true);
    setError(null);
    clear(scope).then(
      (r) => {
        setDone(r);
        setBusy(false);
      },
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };
  if (done) {
    const text = sessionHistoryResultText(done);
    return (
      <Dialog testID="session-history-done" onClose={onClose}>
        <SheetHeader title="Session history cleared" />
        <Text style={{ ...typography.body, color: colors.ink, marginBottom: space.md }}>
          {text.freed}
          {text.skipped ? ` ${text.skipped}` : ''}
        </Text>
        <SheetActions>
          <SheetButton primary label="Done" testID="session-history-done-ok" onPress={onClose} />
        </SheetActions>
      </Dialog>
    );
  }
  return (
    <Dialog testID={`session-history-dialog-${hostId}`} onClose={busy ? () => {} : onClose}>
      <SheetHeader title="Clear session history" />
      <Text style={{ ...typography.body, color: colors.ink, marginBottom: space.md }}>
        Chats stay readable but can't be continued with the provider's full memory. This can't be
        undone.
      </Text>
      {SESSION_HISTORY_SCOPES.map((s) => {
        const selected = scope === s.scope;
        return (
          <Pressable
            key={s.scope}
            testID={`session-history-scope-${s.scope}`}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled: busy }}
            disabled={busy}
            onPress={() => setScope(s.scope)}
            style={{
              padding: space.md,
              borderRadius: radii.radius,
              borderWidth: 1,
              marginBottom: space.sm,
              borderColor: selected ? colors.leaf : colors.divider,
              backgroundColor: selected ? colors.accentTint : colors.paperRaised,
            }}
          >
            <Text style={{ ...typography.body, fontWeight: '600', color: colors.ink }}>
              {s.label}
            </Text>
            <Text style={{ ...typography.meta, color: colors.ink3 }}>
              {formatBytes(scopeBytes(sizes, s.scope))}
            </Text>
          </Pressable>
        );
      })}
      {error ? <ErrorLine testID="session-history-error" message={error} /> : null}
      <SheetActions>
        <SheetButton
          label="Cancel"
          testID="session-history-cancel"
          disabled={busy}
          onPress={onClose}
        />
        <SheetButton
          primary
          label={busy ? 'Clearing…' : `Clear ${formatBytes(scopeBytes(sizes, scope))}`}
          testID="session-history-confirm"
          disabled={busy}
          onPress={run}
        />
      </SheetActions>
    </Dialog>
  );
}

function HostSessionHistory({
  hostId,
  hostName,
}: {
  hostId: string;
  hostName: string | undefined;
}): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const state = useSessionHistory(
    () => api.sessionHistorySizes(hostId),
    (scope) => api.clearSessionHistory(hostId, scope),
  );
  const { sizes, error, loading } = state;
  const title =
    hostName === undefined ? 'Session history stored' : `Session history stored · ${hostName}`;
  const subtitle =
    sizes !== undefined
      ? sessionHistorySub(sizes, hostName)
      : error !== null
        ? `Could not read it: ${error}`
        : 'Checking…';
  return (
    <>
      <Row
        testID={`session-history-${hostId}`}
        title={title}
        subtitle={subtitle}
        right={
          error !== null && sizes === undefined ? (
            <SettingsButton
              testID={`session-history-retry-${hostId}`}
              label="Retry"
              variant="quiet"
              disabled={loading}
              onPress={state.reload}
            />
          ) : (
            <SettingsButton
              testID={`session-history-clear-${hostId}`}
              label="Clear…"
              variant="danger"
              disabled={sizes === undefined}
              onPress={() => setOpen(true)}
            />
          )
        }
      />
      {open && sizes !== undefined ? (
        <ClearDialog
          hostId={hostId}
          sizes={sizes}
          clear={state.clear}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** One row per online host, named only when there is more than one. */
export function SessionHistory(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const all = Object.values(hosts);
  const online = all
    .filter((h) => h.online)
    .sort(
      (a, b) =>
        (hostNameOf(a) ?? '').localeCompare(hostNameOf(b) ?? '') ||
        a.hostId.localeCompare(b.hostId),
    );
  if (online.length === 0) {
    return (
      <NoticeRow
        testID="session-history-no-host"
        text="Session history is read from a host, and none is online."
      />
    );
  }
  return (
    <>
      {online.map((h) => (
        <HostSessionHistory
          key={h.hostId}
          hostId={h.hostId}
          hostName={all.length > 1 ? (hostNameOf(h) ?? undefined) : undefined}
        />
      ))}
    </>
  );
}

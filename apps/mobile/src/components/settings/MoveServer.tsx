// Settings → Server → Move the server (spec/05 § Moving the server; design/move-server): pick a
// host, confirm, then the move as the server's record says it.

import React from 'react';
import { Text, View } from 'react-native';
import { Check, X } from 'lucide-react-native';
import {
  SERVER_MOVE_OLD_COPY,
  SERVER_MOVE_STEP_LABEL,
  serverMoveCopyFraction,
  serverMoveFigure,
  serverMoveRefusal,
  serverMoveTitle,
  useScreenLoad,
  useServerMoveStore,
} from '@patch/client';
import {
  errorCopy,
  formatBytes,
  type ServerMovePreflight,
  type ServerMoveRecord,
  type ServerMoveStepStatus,
} from '@patch/wire';
import { api } from '../../api/rest';
import { useGoBack } from '../../lib/goBack';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { SettingsSection } from '../SettingsSection';
import { Row } from '../ui/Row';
import { Sheet } from '../ui/Sheet';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { Spinner } from '../ui/Spinner';
import { StateChip } from '../ui/StateChip';
import { SettingsPage } from './SettingsPage';
import { ErrorLine, LoadLine, RowValue } from './ui';

type Target = ServerMovePreflight['targets'][number];

function Radio({ on }: { on: boolean }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: radii.pill,
        borderWidth: on ? 6 : 2,
        borderColor: on ? colors.leaf : colors.divider,
      }}
    />
  );
}

function ConfirmMove({
  target,
  preflight,
  onClose,
}: {
  target: Target;
  preflight: ServerMovePreflight;
  onClose: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const large = preflight.dataBytes >= preflight.largeCopyBytes;
  const start = async (): Promise<void> => {
    setStarting(true);
    setError(null);
    try {
      const { move } = await api.serverMoveStart(target.hostId, large);
      // The server's own event may have come first, and is then the newer of the two.
      if (useServerMoveStore.getState().move?.moveId !== move.moveId)
        useServerMoveStore.getState().set(move);
    } catch (e) {
      setError(serverMoveRefusal(e));
      setStarting(false);
    }
  };
  return (
    <Sheet testID="move-confirm" onClose={onClose}>
      <SheetHeader title={`Move to ${target.name}`} />
      <View style={{ gap: space.md }}>
        <Text style={{ ...typography.body, color: colors.ink2 }}>
          {`The server stops while its data is copied and checked, then starts on ${target.name}. Chats are unavailable until this finishes.`}
        </Text>
        {large ? (
          <Text testID="move-size" style={{ ...typography.body, color: colors.ink2 }}>
            {`The data folder is ${formatBytes(preflight.dataBytes)}. Copying it can take a long time.`}
          </Text>
        ) : null}
        {error !== null ? <ErrorLine testID="move-error" message={error} /> : null}
        <SheetActions>
          <SheetButton label="Cancel" testID="move-confirm-cancel" onPress={onClose} />
          <SheetButton
            primary
            label="Move now"
            testID="move-start"
            disabled={starting}
            onPress={() => void start()}
          />
        </SheetActions>
      </View>
    </Sheet>
  );
}

function PickHost(): React.ReactElement {
  const load = useScreenLoad('server-move-preflight', async () => {
    try {
      return await api.serverMovePreflight();
    } catch (e) {
      throw new Error(serverMoveRefusal(e));
    }
  });
  const [picked, setPicked] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const preflight = load.value;
  if (preflight === undefined) {
    return (
      <LoadLine
        view={load.view}
        failed={load.error ?? ''}
        onRetry={() => void load.retry()}
        testID="move-load"
      />
    );
  }
  if (!preflight.eligible) {
    return <ErrorLine testID="move-ineligible" message={preflight.reason ?? ''} />;
  }
  const target = preflight.targets.find((t) => t.hostId === picked);
  return (
    <>
      <SettingsSection title="Move it to" testID="move-targets">
        {preflight.targets.map((t) => {
          const able = t.eligible && t.current !== true;
          const on = t.hostId === picked;
          return (
            <View key={t.hostId} style={{ opacity: able ? 1 : 0.5 }}>
              <Row
                title={t.name}
                subtitle={t.current ? 'Current server' : t.reason}
                leading={<Radio on={on} />}
                role="radio"
                accessibilityLabel={t.name}
                accessibilityState={{ checked: on, disabled: !able }}
                testID={`move-target-${t.hostId}`}
                onPress={able ? () => setPicked(t.hostId) : undefined}
              />
            </View>
          );
        })}
      </SettingsSection>
      <SheetActions>
        <SheetButton
          primary
          label="Continue"
          testID="move-continue"
          disabled={target === undefined}
          onPress={() => setConfirming(true)}
        />
      </SheetActions>
      {confirming && target ? (
        <ConfirmMove target={target} preflight={preflight} onClose={() => setConfirming(false)} />
      ) : null}
    </>
  );
}

function StepMark({ status }: { status: ServerMoveStepStatus }): React.ReactElement {
  const colors = useTheme();
  if (status === 'active') return <Spinner size={18} color={colors.leaf} />;
  if (status === 'done') return <Check size={18} color={colors.leaf} />;
  if (status === 'failed') return <X size={18} color={colors.red} />;
  return (
    <View
      style={{
        width: 18,
        height: 18,
        borderRadius: radii.pill,
        borderWidth: 2,
        borderColor: colors.divider,
      }}
    />
  );
}

function CopyBar({ fraction }: { fraction: number }): React.ReactElement {
  const colors = useTheme();
  const now = Math.round(fraction * 100);
  return (
    <View
      testID="move-bar"
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now }}
      style={{
        height: 6,
        borderRadius: radii.pill,
        backgroundColor: colors.divider,
        overflow: 'hidden',
        marginBottom: space.xl,
      }}
    >
      <View style={{ height: 6, width: `${now}%`, backgroundColor: colors.leaf }} />
    </View>
  );
}

function MoveStatus({ move }: { move: ServerMoveRecord }): React.ReactElement {
  const colors = useTheme();
  const goBack = useGoBack('/(tabs)/settings');
  const [asking, setAsking] = React.useState(false);
  const fraction = serverMoveCopyFraction(move);
  const ask = async (call: () => Promise<unknown>, then?: () => void): Promise<void> => {
    setAsking(true);
    try {
      await call();
      then?.();
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('update'), { detail: e as Error });
    } finally {
      setAsking(false);
    }
  };
  const forget = (): Promise<unknown> => api.serverMoveConfirm();
  const undone = move.state === 'failed' || move.state === 'cancelled';
  return (
    <>
      {move.state === 'running' ? (
        <Text
          testID="move-unavailable"
          style={{ ...typography.secondary, color: colors.ink3, marginBottom: space.md }}
        >
          Chats are unavailable until this finishes
        </Text>
      ) : null}
      {move.state === 'done' ? (
        <SettingsSection>
          <Row
            title="Server now on"
            right={<RowValue testID="move-now-on">{move.targetName}</RowValue>}
          />
          <Row title="Old copy" subtitle={SERVER_MOVE_OLD_COPY} subtitleTestID="move-old-copy" />
        </SettingsSection>
      ) : null}
      {undone ? (
        <SettingsSection>
          <Row
            title={move.reason ?? serverMoveTitle(move)}
            titleTestID="move-reason"
            right={
              <StateChip tone={move.state === 'failed' ? 'bad' : 'quiet'}>Rolled back</StateChip>
            }
          />
        </SettingsSection>
      ) : null}
      <SettingsSection testID="move-steps">
        {move.steps.map(({ step, status }) => (
          <Row
            key={step}
            testID={`move-step-${step}`}
            title={SERVER_MOVE_STEP_LABEL[step]}
            titleColor={status === 'pending' ? colors.ink3 : undefined}
            leading={<StepMark status={status} />}
            accessibilityState={{ busy: status === 'active', checked: status === 'done' }}
            right={<RowValue>{serverMoveFigure(step, move)}</RowValue>}
          />
        ))}
      </SettingsSection>
      {fraction !== null ? <CopyBar fraction={fraction} /> : null}
      <SheetActions>
        {move.state === 'running' && move.cancellable ? (
          <SheetButton
            label="Cancel"
            testID="move-cancel"
            disabled={asking}
            onPress={() => void ask(() => api.serverMoveCancel())}
          />
        ) : null}
        {move.state !== 'running' ? (
          <SheetButton
            primary={move.state === 'done'}
            label={move.state === 'done' ? 'Done' : 'Close'}
            testID="move-done"
            disabled={asking}
            onPress={() => void ask(forget, goBack)}
          />
        ) : null}
        {undone ? (
          <SheetButton
            primary
            label="Try again"
            testID="move-retry"
            disabled={asking}
            onPress={() => void ask(forget)}
          />
        ) : null}
      </SheetActions>
    </>
  );
}

export function MoveServer(): React.ReactElement {
  const move = useServerMoveStore((s) => s.move);
  return (
    <SettingsPage title={move ? serverMoveTitle(move) : 'Move the server'} testID="settings-move">
      {move ? <MoveStatus move={move} /> : <PickHost />}
    </SettingsPage>
  );
}

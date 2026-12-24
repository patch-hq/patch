import React from 'react';
import { Text, View } from 'react-native';
import { Spinner } from '../ui/Spinner';
import * as Clipboard from 'expo-clipboard';
import { useLinkDown, type NodeState, type Reachability } from '@patch/client';
import { mobileBuildInfo } from '../../lib/buildInfo';
import { agoLabel } from '../../lib/agoLabel';
import { diagnosePhone } from '../../lib/reachProbes';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { ButtonRow, Muted, SettingsButton } from './ui';

type Chain = Extract<Reachability, { kind: 'chain' }>;

function stateText(state: NodeState): string {
  switch (state.kind) {
    case 'reachable':
      return state.detail ?? 'Reachable';
    case 'notAnswering':
      return `Not answering: ${state.reason}`;
    case 'cantCheck':
      return state.lastSeenAt === null
        ? "Can't check from here"
        : `Can't check from here. Last seen ${agoLabel(state.lastSeenAt)}`;
  }
}

function reportOf(chain: Chain): string {
  const nodes = [chain.phone, chain.server, ...chain.hosts];
  const build = mobileBuildInfo();
  return [
    `Patch ${build.version}`,
    ...nodes.flatMap((n) => (n.label === null ? [] : [`${n.label}: ${stateText(n.state)}`])),
  ].join('\n');
}

function Node({ label, state }: { label: string; state: NodeState }): React.ReactElement {
  const colors = useTheme();
  const mark =
    state.kind === 'reachable'
      ? { backgroundColor: colors.leaf }
      : state.kind === 'notAnswering'
        ? { backgroundColor: colors.red }
        : { borderWidth: 2, borderStyle: 'dashed' as const, borderColor: colors.inkFaint };
  return (
    <View
      testID={`reach-${state.kind}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        padding: space.md,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.divider,
      }}
    >
      <View style={{ width: 10, height: 10, borderRadius: 5, ...mark }} />
      <View style={{ flex: 1 }}>
        <Text style={{ ...typography.body, color: colors.ink }}>{label}</Text>
        <Text style={{ ...typography.meta, color: colors.ink3 }}>{stateText(state)}</Text>
      </View>
    </View>
  );
}

/** This phone → the Patch server → each host, probed when the page opens and again on Retry. */
export function ReachChain(): React.ReactElement {
  const colors = useTheme();
  const down = useLinkDown();
  const [result, setResult] = React.useState<Reachability | null>(null);
  const [running, setRunning] = React.useState(false);
  const run = React.useCallback(async () => {
    setRunning(true);
    setResult(await diagnosePhone());
    setRunning(false);
  }, []);
  React.useEffect(() => {
    void run();
  }, [down]);

  if (result?.kind === 'offline') {
    return <Muted testID="reach-offline">No internet on this phone.</Muted>;
  }
  return (
    <View style={{ gap: space.sm }}>
      {result === null ? <Spinner color={colors.ink3} /> : null}
      {result?.kind === 'chain'
        ? [result.phone, result.server, ...result.hosts].map((n) =>
            n.label === null ? null : <Node key={n.id} label={n.label} state={n.state} />,
          )
        : null}
      <ButtonRow>
        <SettingsButton
          testID="reach-retry"
          label="Retry"
          disabled={running}
          onPress={() => void run()}
        />
        {result?.kind === 'chain' ? (
          <SettingsButton
            testID="reach-report"
            label="Copy report"
            variant="quiet"
            onPress={() => void Clipboard.setStringAsync(reportOf(result))}
          />
        ) : null}
      </ButtonRow>
    </View>
  );
}

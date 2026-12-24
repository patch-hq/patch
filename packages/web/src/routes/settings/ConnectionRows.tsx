// Reachability, as a chain: this device → the Patch server → each host.

import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import {
  diagnoseReachability,
  probeErrorFailure,
  probeStatusFailure,
  type NodeState,
  type ReachNode,
  type Reachability,
  type ServerProbe,
  useLinkDown,
  usePresenceStore,
} from '@patch/client';
import { getActiveWs } from '../../api/ws.js';
import { BUILD_INFO } from '../../lib/buildInfo.js';
import { formatClock } from '../../lib/formatDateTime.js';
import { serverUrl } from '../../lib/serverOrigin.js';
import { useRestartLocalHost } from '../../lib/useRestartLocalHost.js';
import { Group, Row } from './ui.js';

async function probeServer(): Promise<ServerProbe> {
  try {
    const res = await fetch(serverUrl('/api/healthz'));
    return res.ok ? { ok: true } : probeStatusFailure(res.status);
  } catch (e) {
    return probeErrorFailure(e);
  }
}

const stateText = (s: NodeState): string => {
  if (s.kind === 'reachable') return 'Reachable';
  if (s.kind === 'notAnswering') return `Not answering · ${s.reason}`;
  return s.lastSeenAt === null ? "Can't check from here" : `Last seen ${formatClock(s.lastSeenAt)}`;
};

const nodeLine = (n: ReachNode): string => `${n.label}: ${stateText(n.state)}`;

export const reportOf = (r: Extract<Reachability, { kind: 'chain' }>): string =>
  [
    `Patch ${BUILD_INFO.version} (${BUILD_INFO.gitSha})`,
    nodeLine(r.phone),
    nodeLine(r.server),
    ...r.hosts.map(nodeLine),
  ].join('\n');

function NodeRow({ node, children }: { node: ReachNode; children?: JSX.Element }): JSX.Element {
  return (
    <Row title={node.label} sub={stateText(node.state)} testid={`reach-${node.id}`}>
      <span className="reach-dot" data-state={node.state.kind} aria-hidden />
      {children}
    </Row>
  );
}

export function ConnectionRows(): JSX.Element {
  const [reach, setReach] = useState<Reachability | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const restart = useRestartLocalHost();

  const hasInternet = usePresenceStore((s) => s.hasInternet);
  // Checks overlap (a server probe can outlast a change of connection), so only
  // the newest one's answer is shown.
  const latest = useRef(0);
  const check = useCallback(() => {
    const id = ++latest.current;
    void diagnoseReachability({ hasInternet: () => hasInternet, probeServer }).then((r) => {
      if (id !== latest.current) return;
      setReach(r);
      setCheckedAt(Date.now());
    });
  }, [hasInternet]);
  const linkDown = useLinkDown();
  useEffect(check, [check, linkDown]);

  const again = (): void => {
    getActiveWs()?.reconnectNow();
    check();
  };

  if (reach === null) return <Row title="Checking…" testid="reach-checking" />;
  if (reach.kind === 'offline') return <Row title="Offline" testid="reach-offline" />;
  return (
    <Group
      after={
        <div className="set-actions">
          <button type="button" className="btn" data-testid="reach-again" onClick={again}>
            Check again
          </button>
          <button
            type="button"
            className="btn"
            data-testid="reach-copy"
            onClick={() => void navigator.clipboard.writeText(reportOf(reach))}
          >
            Copy report
          </button>
        </div>
      }
    >
      <NodeRow node={reach.phone} />
      <NodeRow node={reach.server} />
      {reach.hosts.map((h) => (
        <NodeRow key={h.id} node={h}>
          {restart !== null && restart.hostId === h.id ? (
            <button
              type="button"
              className="btn"
              data-testid="reach-restart-host"
              disabled={restart.busy}
              onClick={restart.run}
            >
              {restart.busy ? 'Restarting…' : 'Restart host'}
            </button>
          ) : undefined}
        </NodeRow>
      ))}
      {restart?.error ? <p className="set-error">{restart.error}</p> : null}
      {checkedAt === null ? null : (
        <Row title="Checked" sub={formatClock(checkedAt)} testid="reach-checked" />
      )}
    </Group>
  );
}

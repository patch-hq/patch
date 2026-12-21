// "Where should agents run?" (spec/05 § Desktop first run): this device, marked
// Always, and an optional way to add a computer or server with one command.
// Only on the fresh path, where this computer runs the server.

import { usePresenceStore } from '@patch/client';
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Check, Laptop, Plus, Server } from 'lucide-react';
import { joinInProgress } from '../../lib/joinTask.js';
import { hostLabel, sortHosts } from '../settings/hostScope.js';
import {
  JOIN_STAGES,
  JoinPanel,
  JoinProgress,
  stagesDone,
  useJoin,
} from '../../components/AddMachine.js';
import { Tag } from '../../components/Tag.js';

type View = 'list' | 'add';

const PLATFORM: Record<string, string> = { darwin: 'macOS', linux: 'Linux' };

export interface MachinesFooter {
  (props: {
    onNext: () => void;
    ready: boolean;
    label?: string;
    skip?: string;
    onSkip?: () => void;
    primary?: boolean;
  }): JSX.Element;
}

/**
 * The list, the add screen and the install stages. `Footer` is the welcome
 * page's own, handed in so this file carries no copy of the card layout.
 */
export function MachinesStep({
  onNext,
  Footer,
}: {
  onNext: () => void;
  Footer: MachinesFooter;
}): JSX.Element {
  const [view, setView] = useState<View>('list');
  // The command is minted when Add is first opened and kept for the life of the
  // step, so leaving the add screen does not stop watching the machine install.
  const [opened, setOpened] = useState(false);
  const join = useJoin(opened);
  const hosts = usePresenceStore((s) => s.hosts);
  const all = sortHosts(Object.values(hosts));
  // This device is the host that was here before anything was added: the first
  // one seen, remembered, so a machine that joins never takes its place.
  const thisId = useRef<string | null>(null);
  if (thisId.current === null && all[0]) thisId.current = all[0].hostId;
  const thisHost = all.find((h) => h.hostId === thisId.current) ?? null;
  const added = all.filter((h) => h.hostId !== thisId.current);
  const joining = join.status !== null && joinInProgress(join.status.stage) && !join.ended;
  const failed = join.status?.stage === 'failed' ? join.status : null;

  if (view === 'add') {
    return <AddMachineView join={join} onBack={() => setView('list')} />;
  }
  return (
    <section className="welcome-step" data-testid="machines-step">
      <h1>Where should agents run?</h1>
      <div className="machine-list">
        <div className="machine-row" data-testid="machine-this">
          <span className="machine-icon">
            <Laptop size={22} strokeWidth={1.8} />
          </span>
          <span>
            <span className="machine-name">{thisHost ? hostLabel(thisHost) : 'This device'}</span>
            <br />
            <span className="machine-meta">This device</span>
          </span>
          <Tag tone="accent">
            <Check size={13} strokeWidth={2.5} /> Always
          </Tag>
        </div>
        {added.map((h) => (
          <div className="machine-row" key={h.hostId} data-testid="machine-added">
            <span className="machine-icon">
              <Server size={22} strokeWidth={1.8} />
            </span>
            <span>
              <span className="machine-name">{hostLabel(h)}</span>
              <br />
              <span className="machine-meta">{PLATFORM[h.host?.platform ?? ''] ?? 'Added'}</span>
            </span>
            <Tag tone="accent">
              <Check size={13} strokeWidth={2.5} /> {h.online ? 'Connected' : 'Added'}
            </Tag>
          </div>
        ))}
        {failed ? (
          <div className="machine-row" data-testid="machine-failed-row">
            <span className="machine-icon">
              <Server size={22} strokeWidth={1.8} />
            </span>
            <span>
              <span className="machine-name">{failed.name ?? 'New machine'}</span>
              <br />
              <span className="machine-meta">Failed</span>
            </span>
          </div>
        ) : null}
        {joining && join.status ? (
          <div className="machine-row" data-testid="machine-installing">
            <span className="machine-icon">
              <Server size={22} strokeWidth={1.8} />
            </span>
            <span>
              <span className="machine-name">{join.status.name ?? 'New machine'}</span>
              <br />
              <span className="machine-meta">Installing</span>
            </span>
            <span className="machine-searching">
              <span className="machine-spin" />
              {JOIN_STAGES[Math.min(stagesDone(join.status.stage), JOIN_STAGES.length - 1)]!.label}
            </span>
          </div>
        ) : null}
        <button
          type="button"
          className="machine-add"
          data-testid="machines-add"
          onClick={() => {
            setOpened(true);
            setView('add');
          }}
        >
          <span className="machine-icon">
            <Plus size={18} strokeWidth={2} />
          </span>
          <span>
            <span className="machine-name">Add a computer or server</span>
            {added.length === 0 ? (
              <>
                <br />
                <span className="machine-meta">Optional</span>
              </>
            ) : null}
          </span>
        </button>
      </div>
      <Footer onNext={onNext} ready />
    </section>
  );
}

function AddMachineView({
  join,
  onBack,
}: {
  join: ReturnType<typeof useJoin>;
  onBack: () => void;
}): JSX.Element {
  const status = join.status;
  const stage = status?.stage ?? 'waiting';
  const installing = joinInProgress(stage);
  // Back from a finished install returns to the list, where the machine now is.
  const finished = stage === 'done';
  useEffect(() => {
    if (finished) onBack();
  }, [finished, onBack]);

  return (
    <section className="welcome-step" data-testid="add-machine-step">
      <h1>Add a computer or server</h1>
      {installing && status && !join.ended ? (
        <div className="machine-list">
          <div className="machine-row">
            <span className="machine-icon">
              <Server size={22} strokeWidth={1.8} />
            </span>
            <span>
              <span className="machine-name">{status.name ?? 'New machine'}</span>
              <br />
              <span className="machine-meta">Installing</span>
            </span>
          </div>
          <JoinProgress status={status} showName={false} />
        </div>
      ) : status?.stage === 'failed' ? (
        <div className="machine-list">
          <div className="machine-row" data-testid="machine-failed-row">
            <span className="machine-icon">
              <Server size={22} strokeWidth={1.8} />
            </span>
            <span>
              <span className="machine-name">{status.name ?? 'New machine'}</span>
              <br />
              <span className="machine-meta">Failed</span>
            </span>
          </div>
          <JoinPanel join={join} />
        </div>
      ) : (
        <JoinPanel join={join} />
      )}
      <div className="welcome-footer">
        <button type="button" className="welcome-back" data-testid="welcome-back" onClick={onBack}>
          Back
        </button>
        <button
          type="button"
          className="machine-secondary"
          data-testid="add-machine-later"
          onClick={onBack}
        >
          {installing && !join.ended ? 'Continue in background' : 'Later'}
        </button>
      </div>
    </section>
  );
}

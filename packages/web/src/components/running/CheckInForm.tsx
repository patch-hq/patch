import { useState, type JSX } from 'react';
import { api } from '../../api/rest.js';
import type { RunningWatch } from '../../lib/running.js';
import { StatusRow } from '../StatusRow.js';

/** Changes how often a watch's owning agent is checked in with; the host re-publishes the list. */
export function CheckInForm({
  chatId,
  watch,
  onDone,
}: {
  chatId: string;
  watch: RunningWatch;
  onDone: () => void;
}): JSX.Element {
  const [minutes, setMinutes] = useState(
    String(Math.max(1, Math.round((watch.checkInSec ?? 3600) / 60))),
  );
  const save = async (): Promise<void> => {
    const n = Number(minutes);
    if (!Number.isInteger(n) || n < 1) return;
    await api.watchCheckIn(chatId, watch.id, n * 60);
    onDone();
  };
  return (
    <StatusRow nested>
      <form
        data-testid="running-checkin-form"
        className="status-checkin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <span>Check in every</span>
        <input
          type="number"
          min={1}
          step={1}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          data-testid="running-checkin-input"
          aria-label="Check-in interval in minutes"
        />
        <span>min</span>
        <button type="submit" data-testid="running-checkin-save">
          Set
        </button>
      </form>
    </StatusRow>
  );
}

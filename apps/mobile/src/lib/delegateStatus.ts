// The state's label, shared between the chat screen's delegate tool row and the pushed transcript
// screen so the two never drift (same status, same word).

import type { RunningItem } from '@patch/wire';

export const DELEGATE_STATUS_LABEL: Record<RunningItem['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

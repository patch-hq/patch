// spec/15 § Chat detail — Delegate tool row: the state's label,
// shared between the chat screen's tool row and the pushed transcript screen
// so the two never drift (same status, same word).

import type { DelegateUpdateInfo } from '../stores/chatStore';

export const DELEGATE_STATUS_LABEL: Record<DelegateUpdateInfo['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

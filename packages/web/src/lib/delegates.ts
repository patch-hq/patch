import type { DelegateUpdateInfo } from '../stores/chatStore.js';

export const DELEGATE_STATUS_LABEL: Record<DelegateUpdateInfo['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export const NO_DELEGATES: Record<string, DelegateUpdateInfo> = {};

export function isLiveDelegate(d: DelegateUpdateInfo): boolean {
  return d.status === 'running' || d.status === 'awaiting-permission';
}

/** The still-running child a not-yet-answered `patch_agent` call started. */
export function liveDelegateForCall(
  updates: Record<string, DelegateUpdateInfo>,
  args: Record<string, unknown>,
): { id: string; label: string } | null {
  const title = typeof args['title'] === 'string' ? args['title'].trim() : '';
  const prompt =
    typeof args['prompt'] === 'string' ? args['prompt'].replace(/\s+/g, ' ').trim() : '';
  for (const [id, d] of Object.entries(updates)) {
    if (!isLiveDelegate(d)) continue;
    const stem = d.label.replace(/…$/, '').trim();
    if (title !== '' ? d.label === title : stem !== '' && prompt.startsWith(stem)) {
      return { id, label: d.label };
    }
  }
  return null;
}

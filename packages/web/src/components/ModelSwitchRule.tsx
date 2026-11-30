// ModelSwitchRule — a rule at the bottom of the transcript naming the model
// the chat will switch to. It stays until the next message is sent, so it is
// clear the switch has not happened yet (spec/04 § Model).

import { useEffect, type JSX } from 'react';
import { useChatStore } from '../stores/chatStore.js';
import { useModelSwitchStore } from '../stores/modelSwitchStore.js';
import { compactModelLabel } from '@patch/wire';

export function ModelSwitchRule({ chatId }: { chatId: string }): JSX.Element | null {
  const mark = useModelSwitchStore((s) => s.marks[chatId]);
  const clear = useModelSwitchStore((s) => s.clear);
  const userCount = useChatStore(
    (s) =>
      (s.timelines[chatId] ?? []).filter((e) => e.kind === 'message' && e.role === 'user').length,
  );
  const sent = mark !== undefined && userCount > mark.userCount;
  useEffect(() => {
    if (sent) clear(chatId);
  }, [sent, chatId, clear]);
  if (mark === undefined || sent) return null;
  return (
    <div className="mode-change" data-testid="model-switch-rule" role="separator">
      <span className="mode-change-label">Switching to {compactModelLabel(mark.to)}</span>
    </div>
  );
}

// The home-screen Unread widget (spec/15 § Home-screen widgets): the whole
// ready set, handed to the native widget as JSON to draw and store.

import { requireNative } from '../nativeModule';
import { previewLine } from '../badge';
import { deriveChatTitle } from '../labels';
import type { ChatRow } from '../../stores/types';
import { READY_LABEL, readyState } from './rowState';
import type { Drawing } from './readySurfaces';

interface PatchHomeWidgets {
  setUnread(json: string): Promise<void>;
}

export function readyWidget(rows: readonly ChatRow[]): Drawing {
  const json = JSON.stringify(
    rows.map((r) => ({
      chatId: r.chatId,
      title: deriveChatTitle(r),
      subtitle: previewLine(r) || READY_LABEL[readyState(r)],
      state: readyState(r),
      at: r.lastUserActivity,
    })),
  );
  return {
    key: json,
    failed: 'readyWidgetFailed',
    draw: () => requireNative<PatchHomeWidgets>('PatchHomeWidgets').setUnread(json),
  };
}

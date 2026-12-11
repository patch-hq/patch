import React from 'react';
import { errorCopy, switchTrack, type TrackNav } from '@patch/wire';
import { getWs } from '../../../api/ws';
import { useUiStore } from '../../../stores/uiStore';
import { Pager } from './Pager';

/** Pages the tracks of an edited turn, under it: each is a different conversation, so switching replays the chat. */
export function TrackSwitcher({
  chatId,
  tracks,
}: {
  chatId: string;
  tracks: TrackNav;
}): React.ReactElement {
  const onPage = (index: number): void => {
    const target = index < tracks.index ? tracks.prevBranchId : tracks.nextBranchId;
    if (target === null) return;
    try {
      switchTrack(getWs(), chatId, target);
    } catch (err) {
      useUiStore
        .getState()
        .pushError(errorCopy.failed('switch track'), { detail: (err as Error).message });
    }
  };
  return (
    <Pager
      testID="track-switcher"
      noun="track"
      index={tracks.index}
      count={tracks.total}
      onPage={onPage}
    />
  );
}

import React from 'react';
import type { AttemptPager as AttemptPagerState } from '@patch/wire/rows';
import { Pager } from './Pager';

/** Pages the attempts of one re-sent turn, under its bubble. */
export function AttemptPager({
  seq,
  pager,
  onAttemptAt,
}: {
  seq: number;
  pager: AttemptPagerState;
  onAttemptAt: (seq: number, index: number, lastSeq: number) => void;
}): React.ReactElement {
  return (
    <Pager
      testID="attempt-pager"
      noun="attempt"
      index={pager.index}
      count={pager.count}
      onPage={(index) => onAttemptAt(seq, index, pager.lastSeq)}
    />
  );
}

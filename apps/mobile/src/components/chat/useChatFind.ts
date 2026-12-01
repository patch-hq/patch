import React from 'react';
import type { ChatEventEntry } from '../../stores/chatStore';
import { findMessageSeqs, stepIndex } from '../../lib/chatFind';

/** Find in this chat (spec/15 § Find in chat): the matches are messages, and each step jumps to one. */
export function useChatFind(
  chatId: string,
  visibleTimeline: ChatEventEntry[],
  jumpToSeq: (seq: number) => void,
) {
  const [findOpen, setFindOpen] = React.useState(false);
  const [findQuery, setFindQuery] = React.useState('');
  const [findIndex, setFindIndex] = React.useState(-1);
  const findSeqs = React.useMemo(
    () => (findOpen ? findMessageSeqs(visibleTimeline, findQuery) : []),
    [findOpen, visibleTimeline, findQuery],
  );
  React.useEffect(() => {
    setFindIndex(findSeqs.length === 0 ? -1 : 0);
  }, [findOpen, findQuery, chatId]);
  // Bumped by every Next/Prev tap: with a single match the index never moves,
  // so a tap has to ask for the jump itself.
  const [findStep, setFindStep] = React.useState(0);
  const findSeq = findSeqs[findIndex];
  // Keyed on the SEQ jumped to, not the match count: a query that swaps one match for another keeps the same index.
  React.useEffect(() => {
    if (findSeq === undefined) return;
    jumpToSeq(findSeq);
  }, [findSeq, findStep, jumpToSeq]);
  const closeFind = React.useCallback((): void => {
    setFindOpen(false);
    setFindQuery('');
  }, []);
  return {
    open: findOpen,
    toggle: (): void => (findOpen ? closeFind() : setFindOpen(true)),
    barProps: {
      query: findQuery,
      onQuery: setFindQuery,
      position: findIndex,
      count: findSeqs.length,
      onStep: (d: 1 | -1): void => {
        setFindIndex((i) => stepIndex(i, d, findSeqs.length));
        setFindStep((n) => n + 1);
      },
      onClose: closeFind,
    },
  };
}

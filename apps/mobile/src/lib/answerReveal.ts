import { TextInput } from 'react-native';

interface Box {
  y: number;
  height: number;
}

/**
 * How far the inverted transcript's offset must move to bring the answer box fully into the list's viewport,
 * or 0 when it is already there. Positive moves older content down (a box above the top edge); negative moves
 * it up (a box below the bottom edge). A box taller than the viewport shows its bottom, where the caret is.
 */
export function answerRevealDelta(list: Box, input: Box): number {
  const above = list.y - input.y;
  const below = input.y + input.height - (list.y + list.height);
  if (below > 0) return -below;
  if (above > 0) return above;
  return 0;
}

type Measurable = {
  measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void;
};

/** Measures the focused answer box against the transcript viewport and reports how far to scroll to show it. */
export function measureAnswerReveal(list: Measurable, onDelta: (delta: number) => void): void {
  const input = TextInput.State.currentlyFocusedInput();
  if (!input) return;
  list.measureInWindow((_lx, listY, _lw, listHeight) => {
    input.measureInWindow((_ix, inputY, _iw, inputHeight) => {
      const delta = answerRevealDelta(
        { y: listY, height: listHeight },
        { y: inputY, height: inputHeight },
      );
      if (delta !== 0) onDelta(delta);
    });
  });
}

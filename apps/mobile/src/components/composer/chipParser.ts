import { findChipTokens } from '@patch/client';
import type { MarkdownRange, MarkdownStyle } from '@expensify/react-native-live-markdown';
import { skillChipColors, type ThemeColors } from '../../lib/theme';

/** Half the glyph box (about 20dp at the field's 16px type): the ends are fully round. */
const CHIP_RADIUS = 10;

/**
 * The live-markdown parser for the draft: one range per completed `/<name>`.
 * It runs on the UI thread at every edit, so it only closes over the two name
 * sets; a new set gives a new parser, which the input re-registers and re-styles with.
 * Skills draw as `mention-user` and provider commands as `mention-report`,
 * the two range types the input styles with different colours.
 */
export function makeChipParser(
  names: ReadonlySet<string>,
  providerCommands: ReadonlySet<string>,
): (text: string) => MarkdownRange[] {
  return (text) => {
    'worklet';
    return findChipTokens(text, names).map((chip) => ({
      type: providerCommands.has(chip.name) ? 'mention-report' : 'mention-user',
      start: chip.start,
      length: chip.end - chip.start,
    }));
  };
}

/** Pill and text colours for the two range types `makeChipParser` emits. */
export function chipMarkdownStyle(colors: ThemeColors): Partial<MarkdownStyle> {
  const chip = skillChipColors(colors);
  const pill = { backgroundColor: chip.fill, borderRadius: CHIP_RADIUS };
  return {
    mentionUser: { ...pill, color: chip.text },
    mentionReport: { ...pill, color: chip.providerText },
  };
}

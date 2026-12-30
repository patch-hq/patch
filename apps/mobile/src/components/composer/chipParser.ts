import { findChipTokens } from '@patch/client';
import type { MarkdownRange, MarkdownStyle } from '@expensify/react-native-live-markdown';
import { skillChipColors, type ThemeColors } from '../../lib/theme';

/** Half the glyph box (about 20dp at the field's 16px type): the ends are fully round. */
const CHIP_RADIUS = 10;

/**
 * The live-markdown parser for the draft: one range per chip.
 * It runs on the UI thread at every edit, so it only closes over the two name
 * sets; a new set gives a new parser, which the input re-registers and re-styles with.
 * Skills and files draw as `mention-user` and provider commands as `mention-report`,
 * the two range types the input styles with different colours; a file's quotes are `syntax`, drawn
 * over its pill in the pill's own colour so they do not show.
 */
export function makeChipParser(
  names: ReadonlySet<string>,
  providerCommands: ReadonlySet<string>,
): (text: string) => MarkdownRange[] {
  return (text) => {
    'worklet';
    return findChipTokens(text, names).flatMap((chip): MarkdownRange[] => {
      const { start, end } = chip;
      const length = end - start;
      if (chip.kind === 'skill') {
        const type = providerCommands.has(chip.name) ? 'mention-report' : 'mention-user';
        return [{ type, start, length }];
      }
      return [
        { type: 'mention-user', start, length },
        { type: 'syntax', start: start + 1, length: 1 },
        { type: 'syntax', start: end - 1, length: 1 },
      ];
    });
  };
}

/** Colours for the range types `makeChipParser` emits. */
export function chipMarkdownStyle(colors: ThemeColors): Partial<MarkdownStyle> {
  const chip = skillChipColors(colors);
  const pill = { backgroundColor: chip.fill, borderRadius: CHIP_RADIUS };
  return {
    mentionUser: { ...pill, color: chip.text },
    mentionReport: { ...pill, color: chip.providerText },
    syntax: { color: chip.fill },
  };
}

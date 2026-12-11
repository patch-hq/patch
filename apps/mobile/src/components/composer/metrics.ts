import { COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';
import { fonts, space } from '../../lib/theme';

export const ICON_SIZE = 20;
export const ICON_STROKE = 1.75;
export const ACTION_SIZE = 36;
export const ACTION_HEIGHT = 40;
/** In-field controls sit just above the action row, so their touch area stops at the field's bottom edge rather than reaching Send. */
export const FIELD_CONTROL_HIT_SLOP = { top: 12, left: 12, right: 12, bottom: 0 };
/** The mic and + sit inside the field's bottom corners and ride with the last line as it grows. */
export const FIELD_BUTTON_SIZE = 32;
export const FIELD_BUTTON_INSET = (COMPOSER_MIN_HEIGHT - FIELD_BUTTON_SIZE) / 2;
/** Text keeps clear of the corner buttons by this much each side. */
export const FIELD_PAD_SIDE = FIELD_BUTTON_SIZE + FIELD_BUTTON_INSET + space.xs;
/**
 * The draft's type, shared by the input and the mirrors drawn over it (chips,
 * live dictation). They must lay out identically: a mirror in a different face
 * or line height wraps and stacks the lines differently from the input that
 * sizes and scrolls the box, so its last line ends up under the bottom edge.
 */
export const FIELD_TEXT = { fontFamily: fonts.body, fontSize: 16, lineHeight: 22 } as const;
/** Send and Stop are the one filled circle in the row, the size the Pad draws. */
export const SEND_SIZE = 40;
export const FIELD_RADIUS = 22;

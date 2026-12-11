import { COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';
import { space } from '../../lib/theme';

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
export const FIELD_FONT_SIZE = 16;
/** Send/Stop paint a smaller circle than the 36px token and make up the rest in hit slop. */
export const SEND_VISUAL_SIZE = 30;
export const SEND_HIT_SLOP = (ACTION_SIZE - SEND_VISUAL_SIZE) / 2;

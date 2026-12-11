// Sizes the composer's parts share. The action row's controls are one glyph
// size so they read as a matched set; 36 not 40 because the row carries seven
// controls and on a 360dp phone every 4px of each is width the model pill needs
// (the hit slop keeps the touch target bigger than the drawn button).

import { space } from '../../lib/theme';
import { COMPOSER_MIN_HEIGHT } from '../../lib/composerHeight';

export const ICON_SIZE = 20;
export const ICON_STROKE = 1.75;
export const ACTION_SIZE = 36;
/** The action row's hit area height; the glyphs inside stay 20px. */
export const ACTION_HEIGHT = 40;
/** Extra touchable margin around the mic/attach targets. */
export const MIC_HIT_SLOP = 12;
/** In-field controls sit just above the action row, so their touch area stops at the field's bottom edge rather than reaching Send. */
export const FIELD_CONTROL_HIT_SLOP = { top: 12, left: 12, right: 12, bottom: 0 };
// The mic sits INSIDE the text field, at its bottom-right corner, so it rides
// with the last line as the field grows. Drawn small and in the quiet ink at
// rest; the field's right padding keeps text from running under it.
export const FIELD_MIC_SIZE = 32;
export const FIELD_MIC_ICON_SIZE = 20;
export const FIELD_MIC_INSET = (COMPOSER_MIN_HEIGHT - FIELD_MIC_SIZE) / 2;
export const FIELD_PAD_RIGHT = FIELD_MIC_SIZE + FIELD_MIC_INSET + space.xs;
// The + (what goes into the message) mirrors the mic at the field's
// bottom-left, so the text keeps clear of it the same way.
export const FIELD_PAD_LEFT = FIELD_MIC_SIZE + FIELD_MIC_INSET + space.xs;
// Send/Stop are the only action-row controls that paint a filled circle
// rather than an outline glyph, so at the shared 36px token they read heavier
// than their neighbours (Todoist 6hf2JM6695c7rhJ6 — "looks big even if it
// isn't"). Paint the circle smaller and make up the difference in hit slop,
// so the touch target still matches every other 36px control in the row.
export const SEND_STOP_VISUAL_SIZE = 30;
export const SEND_STOP_HIT_SLOP = (ACTION_SIZE - SEND_STOP_VISUAL_SIZE) / 2;
export const SEND_ICON_SIZE = 18;
export const STOP_ICON_SIZE = 14;
/**
 * How far the finger may wander during a press before React Native calls the
 * press rect left. Deliberately far wider than the button: a hold-to-talk
 * gesture lasts as long as a sentence, and the finger WILL move over that
 * time.
 */
export const MIC_PRESS_RETENTION = 80;

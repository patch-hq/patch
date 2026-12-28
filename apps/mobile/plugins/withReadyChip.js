// Expo config plugin: the status-bar ready chip (spec/15 § Ready chip).
// PatchReadyChipModule posts one ongoing notification that asks to be a Live
// Update, so Android 16 shows its short text ("2 ready") as a chip by the
// clock. Writes the module + package and registers the package (not
// autolinked), same pattern as withCrashCapture.js. POST_PROMOTED_NOTIFICATIONS
// is already in app.config.ts's permissions for the call notification.

const withNativeModule = require('./withNativeModule');

module.exports = (config) => withNativeModule(config, 'PatchReadyChip');

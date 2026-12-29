// Expo config plugin: image paste into the composer (spec/15 § Composer —
// "Paste"). Long-press → Paste with an image on the clipboard, and a
// keyboard's image insertion (Gboard GIFs / stickers), both arrive through
// one androidx OnReceiveContentListener that PatchPasteModule installs on the
// composer's EditText (src/lib/nativePaste.ts asks for it by React tag).
//
// Nothing in the manifest changes; this only writes the module + package and
// registers the package (not autolinked), same pattern as withShareIntent.js.
// Written as plain JS so Expo's plugin resolver can require it without a
// TypeScript loader.

const withNativeModule = require('./withNativeModule');

module.exports = (config) => withNativeModule(config, 'PatchPaste');

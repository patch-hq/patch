// Which names in the downloads folder are Patch Voice's own, as opposed to Patch's.
//
// Two mirrors fill one folder: Patch's (release-mirror.ts) from Patch's release and Voice's
// (voice-release-mirror.ts) from Voice's. Each may write only its own names, so neither release can
// replace a file of the other, whatever it contains.

/**
 * Every name this mirror may write, and no other. Voice's own APK is `patch-voice-app-<v>.apk`, never
 * `patch-voice-<v>.apk`: that is the name Patch's release gives the copy it carries for installs from before
 * Patch Voice was separate, where <v> is Patch's version, and the two versions can be equal.
 */
export const VOICE_OWN_FILES =
  /^(patch-voice-app-\d+\.\d+\.\d+\.apk|voice-(latest|release|mobile-update|release-mirror)\.json|voice-release\.json\.sig)$/;

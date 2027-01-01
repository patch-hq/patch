/** The project's public home on GitHub: where servers, hosts and phones get releases. */
export const RELEASE_REPO = 'patch-hq/patch';

/**
 * Patch Voice's own repository: the releases of the voice-only app. It is a separate app with
 * its own releases, manifest and update bundles; its signed manifest says `app: "patch-voice"`.
 */
export const VOICE_RELEASE_REPO = 'patch-hq/patch-voice';

/** Patch Voice's over-the-air bundles run only on runtimes that start with this. */
export const VOICE_RUNTIME_PREFIX = 'voice-';

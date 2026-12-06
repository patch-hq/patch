import type { voiceLocations } from '../voiceComponent.js';

/** Where voice's native pieces are on this host, and whether they are there yet. */
export interface VoiceFiles {
  /** Installed from an artifact, so voice's native pieces come from the voice component. */
  isArtifact: boolean;
  /** The voice component is installed. */
  installed: () => boolean;
  /** Throws VoiceComponentMissingError when the component is needed and not installed. */
  loc: () => ReturnType<typeof voiceLocations>;
}

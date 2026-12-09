// Test stub for expo-audio: a recorder that "captures" instantly and the two
// recording-permission calls (read without prompting / request).
class AudioRecorder {
  get uri(): string | null {
    return 'file:///tmp/test.m4a';
  }
  async prepareToRecordAsync(): Promise<void> {}
  record(): void {}
  async stop(): Promise<void> {}
}
export const AudioModule = { AudioRecorder };
export type { AudioRecorder };
export const RecordingPresets = { HIGH_QUALITY: {} as unknown };
export async function requestRecordingPermissionsAsync(): Promise<{ granted: boolean }> {
  return { granted: true };
}
// Read the current grant WITHOUT prompting — how dictation warms the audio
// plane before the user ever touches the mic.
export async function getRecordingPermissionsAsync(): Promise<{ granted: boolean }> {
  return { granted: true };
}
export async function setAudioModeAsync(): Promise<void> {}

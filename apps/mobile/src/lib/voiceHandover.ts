// The pairing code the phone app hands to Patch Voice on the same phone (spec/07 § Voice-only
// app → Setting it up; PatchVoiceHandoverModule.kt).

import { NativeEventEmitter } from 'react-native';
import { requireNative } from './nativeModule';

interface VoiceHandoverNative {
  send(code: string): Promise<void>;
  take(): Promise<string | null>;
  addListener(event: string): void;
  removeListeners(count: number): void;
}

const native = (): VoiceHandoverNative => requireNative('PatchVoiceHandover');

/** Open Patch Voice with `code`. */
export const handToVoiceApp = async (code: string): Promise<void> => native().send(code);

/** Whether a handover failed for want of a Patch Voice that can take one. */
export const voiceAppMissing = (e: unknown): boolean =>
  (e as { code?: string }).code === 'voice_app_missing';

/** Give `use` each code handed to this app: one already waiting, and any that comes later. */
export function onHandedCode(use: (code: string) => void): () => void {
  const module = native();
  const take = (): void =>
    void module.take().then((code) => {
      if (code !== null) use(code);
    });
  const sub = new NativeEventEmitter(module).addListener('PatchVoiceHandover', take);
  take();
  return () => sub.remove();
}

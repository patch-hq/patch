// Which engine the composer mic dictates with on the phone (spec/07 §
// Dictation engines): this phone's own choice (`deviceDictation`), else the
// engine set for phones.

import {
  dictationEngineFor as wireEngineFor,
  type DictationConfig,
  type DictationEngine as SettingEngine,
} from '@patch/wire/audio';
import type { Open } from '@patch/wire';
import type { DictationEngine } from './dictation';

/** Throws, with the sentence to show, when this phone's choice cannot run on a phone. */
export function dictationEngineFor(
  dictation: DictationConfig,
  own?: {
    surfaceId?: string | undefined;
    deviceDictation?: Record<string, Open<SettingEngine>> | undefined;
  },
): {
  engine: DictationEngine;
  tidy: boolean;
} {
  const chosen = wireEngineFor(dictation, 'mobile', own);
  switch (chosen) {
    case 'device':
      return { engine: 'phone', tidy: dictation.tidy };
    case 'deepgram':
    case 'elevenlabs':
    case 'host':
      return { engine: 'stream', tidy: dictation.tidy };
    case 'whisper':
    case 'groq':
      // Groq is request/response like Whisper: the host re-reads the recording
      // for the live words and reads the whole clip once it ends.
      return { engine: 'whisper', tidy: false };
    case 'local':
      // wireEngineFor already refuses `local` on a phone; unreachable.
      throw new Error(
        'Parakeet runs only in the desktop app. Pick another engine in Settings → Dictation.',
      );
  }
}

import { readPieces, type Reading } from '@patch/wire/recording-pieces';
import { api } from '../api/rest.js';
import { pcm16ToWavBlob } from './pcmWav.js';

const viaRoute = (clip: Blob): Promise<{ transcript: string }> =>
  api.voiceTranscribe({ name: 'voice.wav', source: clip });

/** The words of a whole recording, read in pieces; a piece that fails throws and stays unread. `read` is a test seam. */
export const transcribeReading = (
  reading: Reading,
  read: (clip: Blob) => Promise<{ transcript: string }> = viaRoute,
): Promise<string> =>
  readPieces(reading, async (pcm) => (await read(pcm16ToWavBlob(pcm))).transcript.trim());

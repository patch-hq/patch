import { readPieces, type Reading } from '@patch/wire/recording-pieces';
import { api } from '../api/rest.js';
import { pcm16ToWavBlob } from './pcmWav.js';

/** The words of a whole recording, read in pieces; a piece that fails throws and stays unread. */
export const transcribeReading = (reading: Reading): Promise<string> =>
  readPieces(reading, async (pcm) => {
    const read = await api.voiceTranscribe({ name: 'voice.wav', source: pcm16ToWavBlob(pcm) });
    return read.transcript.trim();
  });

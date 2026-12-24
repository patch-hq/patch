import { MIC_SAMPLE_RATE } from './pcmDownsample.js';

/** Mono 16-bit PCM as a WAV blob. */
export function pcm16ToWavBlob(pcm: Int16Array, sampleRate = MIC_SAMPLE_RATE): Blob {
  const dataSize = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buffer);
  const ascii = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, dataSize, true);
  new Int16Array(buffer, 44).set(pcm);
  return new Blob([buffer], { type: 'audio/wav' });
}

/** The samples of a WAV blob made by `pcm16ToWavBlob`. */
export async function wavBlobToPcm16(wav: Blob): Promise<Int16Array> {
  const bytes = await wav.arrayBuffer();
  if (bytes.byteLength < 44 || new TextDecoder().decode(bytes.slice(0, 4)) !== 'RIFF')
    throw new Error('the clip is not a WAV file');
  return new Int16Array(bytes.slice(44));
}

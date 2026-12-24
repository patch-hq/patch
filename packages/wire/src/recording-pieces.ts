// Reading a whole recording through the transcribe route, when the live words cannot vouch for all of
// it (spec/07 § Dictation into the composer). A recording too long for one request is cut into pieces,
// each at the quietest moment near its limit so a cut falls between words, and read in order.

const SAMPLE_RATE = 16000;
/** One request's audio: five minutes, 9.6 MB as a WAV, well under the server's 25 MB. */
export const PIECE_SAMPLES = 5 * 60 * SAMPLE_RATE;
/** A cut is looked for in the last thirty seconds of a piece. */
const SEARCH_SAMPLES = 30 * SAMPLE_RATE;
const WINDOW = SAMPLE_RATE / 4;

const levelOf = (pcm: Int16Array, at: number): number => {
  let sum = 0;
  for (let i = at; i < at + WINDOW; i++) sum += Math.abs(pcm[i]!);
  return sum;
};

function cutAfter(pcm: Int16Array, from: number): number {
  const limit = from + PIECE_SAMPLES;
  if (limit >= pcm.length) return pcm.length;
  let quietest = limit - WINDOW;
  let lowest = Infinity;
  for (let at = limit - SEARCH_SAMPLES; at + WINDOW <= limit; at += WINDOW / 2) {
    const level = levelOf(pcm, at);
    if (level < lowest) {
      lowest = level;
      quietest = at;
    }
  }
  return quietest + WINDOW / 2;
}

export function piecesOf(pcm: Int16Array): Int16Array[] {
  const pieces: Int16Array[] = [];
  for (let from = 0; from < pcm.length; ) {
    const to = cutAfter(pcm, from);
    pieces.push(pcm.subarray(from, to));
    from = to;
  }
  return pieces;
}

/** A recording being read: the pieces already read stay read, so a retry never reads them again. */
export interface Reading {
  pcm: Int16Array;
  texts: string[];
}

export const readingOf = (pcm: Int16Array): Reading => ({ pcm, texts: [] });

/** The words of the whole recording, reading each piece still unread in order. A piece that fails throws and stays unread. */
export async function readPieces(
  reading: Reading,
  read: (piece: Int16Array) => Promise<string>,
): Promise<string> {
  const pieces = piecesOf(reading.pcm);
  while (reading.texts.length < pieces.length) {
    reading.texts.push((await read(pieces[reading.texts.length]!)).trim());
  }
  return reading.texts.filter((t) => t.length > 0).join(' ');
}

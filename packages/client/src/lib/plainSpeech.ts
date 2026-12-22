import { speakableText } from '@patch/wire/speakable';

/** Markdown source to what is read aloud: the voice skip list dropped (spec/07 § What a call skips). Each line ends as a sentence. */
export function plainSpeech(markdown: string): string {
  return speakableText(markdown)
    .replace(/([^.!?:;,])\n/g, '$1.\n')
    .replace(/\s+/g, ' ')
    .trim();
}

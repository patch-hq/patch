// The live words of a voice NOTE (dictation) on a backend that streams its own
// words (`openLiveStream`, spec/07 § Live transcript). The stream reports the
// phrase in progress; this keeps the finished phrases before it, so the
// preview is the whole dictation so far, not just the latest phrase.
//
// A backend that can only read a whole clip (Groq, the host's Whisper or
// Parakeet) gives NO preview: the recording is read once when the dictation
// ends. Re-reading the growing recording to fake live words only ever showed
// them in lumps, rationed by the provider's request limit.

export interface NotePreviewDeps {
  /** Paint the whole dictation so far. */
  send(text: string): void;
}

export class NotePreview {
  private readonly deps: NotePreviewDeps;
  /** Finished phrases' words, which will not change again. */
  private readonly settled: string[] = [];
  /** The latest phrase's words so far. */
  private current = '';
  /** A phrase has started since `current` was last settled. */
  private newPhrase = false;
  private lastSent = '';

  constructor(deps: NotePreviewDeps) {
    this.deps = deps;
  }

  /**
   * The VAD heard a new phrase begin. The last phrase's words stand; a
   * stream's words that land after this belong to the new phrase (the caller
   * drops a closed stream's late words).
   */
  speechStart(): void {
    this.newPhrase = true;
  }

  /** The streaming backend's words for the phrase in progress. */
  streamed(text: string): void {
    if (this.newPhrase) {
      if (this.current) this.settled.push(this.current);
      this.current = '';
      this.newPhrase = false;
    }
    this.current = text.trim();
    this.emit();
  }

  /** The words so far, as painted. */
  text(): string {
    return [...this.settled, this.current].filter((t) => t.length > 0).join(' ');
  }

  private emit(): void {
    const text = this.text();
    if (text.length === 0 || text === this.lastSent) return;
    this.lastSent = text;
    this.deps.send(text);
  }
}

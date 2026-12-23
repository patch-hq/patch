// expo-video stand-in for unit tests: records the players created and lets a
// test end or fail the clip.

type Listener = (payload?: unknown) => void;

export class StubPlayer {
  uri: string;
  showNowPlayingNotification = false;
  staysActiveInBackground = false;
  audioMixingMode = 'auto';
  playbackRate = 1;
  preservesPitch = false;
  playing = false;
  released = false;
  private listeners = new Map<string, Listener>();
  constructor(source: { uri: string }) {
    this.uri = source.uri;
  }
  addListener(name: string, fn: Listener): { remove(): void } {
    this.listeners.set(name, fn);
    return { remove: () => this.listeners.delete(name) };
  }
  play(): void {
    this.playing = true;
  }
  async replaceAsync(source: { uri: string }): Promise<void> {
    this.uri = source.uri;
    this.playing = false;
  }
  release(): void {
    this.released = true;
  }
  emit(name: string, payload?: unknown): void {
    this.listeners.get(name)?.(payload);
  }
}

export type VideoPlayer = StubPlayer;

let _players: StubPlayer[] = [];

export function createVideoPlayer(source: { uri: string }): StubPlayer {
  const p = new StubPlayer(source);
  _players.push(p);
  return p;
}

export function __players(): StubPlayer[] {
  return _players;
}

export function __resetVideo(): void {
  _players = [];
}

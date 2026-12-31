// The card that plays a sound file an agent showed (spec/15 § Chat detail, Sound files).

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, forgetAccount } from '@patch/client';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  flush,
  renderRN,
  textOf,
} from './testUtils/render';
import { serveLinks } from './testUtils/mediaLinks';
import { TEST_SERVER_URL } from './stubs/mmkv';
import * as VideoStub from './stubs/expo-video';
import { ViewFileCard } from '../src/components/chat/timeline/FileCards';
import { viewFilePayload } from '../src/components/chat/timeline/helpers';
import { useReadAloud } from '../src/lib/readAloud';
import { useSoundFile } from '../src/lib/soundFile';

const A = '/api/chats/c1/artifact/a';
const B = '/api/chats/c1/artifact/b';

type Rendered = ReturnType<typeof renderRN>;

function card(url = A, name = 'fish.mp3'): Rendered {
  const view = viewFilePayload([
    { type: 'text', text: JSON.stringify({ ok: true, kind: 'audio', url, name }) },
  ]);
  return renderRN(<ViewFileCard view={view!} />);
}
const button = (r: Rendered) => findHost(r.root, byTestId('sound-button'));
const label = (r: Rendered): string => button(r).props.accessibilityLabel as string;
const press = async (r: Rendered): Promise<void> => {
  actSync(() => button(r).props.onPress());
  await flush();
};
const latest = (): VideoStub.StubPlayer => VideoStub.__players().at(-1)!;
const begin = (length = 188): void =>
  actSync(() => {
    const p = latest();
    p.status = 'readyToPlay';
    p.emit('sourceLoad', { duration: length });
    p.emit('playingChange', { isPlaying: true });
  });

beforeEach(() => {
  vi.restoreAllMocks();
  serveLinks();
  useSoundFile.getState().stop();
  useReadAloud.setState({ speaking: null, loading: false, readAll: false });
  VideoStub.__resetVideo();
});

describe('a sound file in a chat', () => {
  it('loads, plays and pauses from its button, showing how far through it is', async () => {
    const r = card();
    expect(label(r)).toBe('Play fish.mp3');
    await press(r);
    expect(label(r)).toBe('Stop loading fish.mp3');
    expect(latest()).toMatchObject({
      uri: `${TEST_SERVER_URL}${A}?link=read`,
      title: 'fish.mp3',
      playing: true,
      showNowPlayingNotification: true,
      staysActiveInBackground: true,
    });
    begin();
    actSync(() => latest().emit('timeUpdate', { currentTime: 72 }));
    expect(textOf(findHost(r.root, byTestId('sound-time')))).toBe('1:12 / 3:08');
    expect(label(r)).toBe('Pause fish.mp3');
    await press(r);
    expect(latest().playing).toBe(false);
    expect(label(r)).toBe('Play fish.mp3');
    await press(r);
    expect(VideoStub.__players()).toHaveLength(1);
    expect(latest().playing).toBe(true);
  });

  it('follows a pause from the lock screen, but not a stall', async () => {
    const r = card();
    await press(r);
    begin();
    latest().status = 'loading';
    actSync(() => latest().emit('playingChange', { isPlaying: false }));
    expect(label(r)).toBe('Pause fish.mp3');
    latest().status = 'readyToPlay';
    actSync(() => latest().emit('playingChange', { isPlaying: false }));
    expect(label(r)).toBe('Play fish.mp3');
  });

  it('moves to where the line is dragged, on release', async () => {
    const r = card();
    await press(r);
    begin(200);
    const at = (locationX: number) => ({ nativeEvent: { locationX } });
    const line = () => findHost(r.root, byTestId('sound-progress')).props;
    actSync(() => line().onLayout({ nativeEvent: { layout: { width: 100 } } }));
    actSync(() => line().onResponderGrant(at(10)));
    actSync(() => line().onResponderMove(at(50)));
    expect(textOf(findHost(r.root, byTestId('sound-time')))).toBe('1:40 / 3:20');
    expect(latest().currentTime).toBe(0);
    actSync(() => line().onResponderRelease(at(500)));
    expect(latest().currentTime).toBe(200);
  });

  it('is ready to play again when it ends, with the player let go', async () => {
    const r = card();
    await press(r);
    begin();
    actSync(() => latest().emit('playToEnd'));
    expect(latest().released).toBe(true);
    expect(label(r)).toBe('Play fish.mp3');
    expect(findAllHost(r.root, byTestId('sound-time'))).toHaveLength(0);
  });

  it('says when it cannot play, and tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = card();
    await press(r);
    actSync(() => latest().emit('statusChange', { status: 'error', error: { message: 'bad' } }));
    expect(textOf(findHost(r.root, byTestId('sound-error')))).toBe('Couldn’t play this file');
    expect(latest().released).toBe(true);
    await press(r);
    expect(VideoStub.__players()).toHaveLength(2);
    begin();
    expect(label(r)).toBe('Pause fish.mp3');
  });

  it('stopping before the file is reached opens no player', async () => {
    const r = card();
    actSync(() => button(r).props.onPress());
    actSync(() => button(r).props.onPress());
    await flush();
    expect(VideoStub.__players()).toHaveLength(0);
    expect(label(r)).toBe('Play fish.mp3');
  });
});

describe('one sound at a time', () => {
  it('starting another file ends the first', async () => {
    const a = card(A, 'a.mp3');
    const b = card(B, 'b.mp3');
    await press(a);
    begin();
    const first = latest();
    await press(b);
    expect(first.released).toBe(true);
    expect(label(a)).toBe('Play a.mp3');
    expect(label(b)).toBe('Stop loading b.mp3');
  });

  it('a file ends a message being read, and a message read ends a file', async () => {
    vi.spyOn(api, 'ttsClip').mockReturnValue(new Promise(() => undefined));
    useReadAloud.getState().speak('c1:1', 'hello');
    const r = card();
    await press(r);
    expect(useReadAloud.getState().speaking).toBeNull();
    begin();
    actSync(() => useReadAloud.getState().speak('c1:1', 'hello'));
    expect(latest().released).toBe(true);
    expect(useSoundFile.getState().sound).toBeNull();
  });

  it('leaving the account ends it', async () => {
    await press(card());
    actSync(() => forgetAccount());
    expect(latest().released).toBe(true);
  });
});

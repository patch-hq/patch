// The mics in a Pad's editor (its note boxes and message bar), on the phone (spec/14 § Pads). The
// editor asks (`pad:dictate`); the recording is the app's one dictation session, and the words, or
// that there are none, go back to the editor. Words that land with no editor up are held for it.

import React from 'react';
import { useFocusEffect } from 'expo-router';
import { beginDictation } from './beginDictation';
import { dictationSession, useDictationSessionStore } from './dictationSession';
import { registerWordSink } from './dictationWords';
import { takePadWords } from './padWords';

interface Said {
  type?: unknown;
  action?: unknown;
  visible?: unknown;
}

export function usePadDictation(
  padId: string,
  pad: { chatId: string; name: string } | null,
  post: (message: object) => void,
): {
  /** What the editor said, when it is about dictation or that it is up. */
  hear: (message: Said) => void;
  /** The editor's page is loading, so it cannot take words. */
  reloading: () => void;
} {
  const key = `pad:${padId}`;
  const [up, setUp] = React.useState(false);
  const [inView, setInView] = React.useState(true);
  const [focused, setFocused] = React.useState(true);
  const postRef = React.useRef(post);
  postRef.current = post;

  React.useEffect(() => {
    if (!up) return undefined;
    const land = (text: string): void =>
      postRef.current({ type: 'pad:dictation', status: 'done', text });
    const held = takePadWords(padId);
    if (held !== undefined) land(held);
    // The reason there are none has been shown: the editor only lets its mic go.
    return registerWordSink(key, { take: land, none: () => land('') });
  }, [key, padId, up]);

  useFocusEffect(
    React.useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const shown = up && inView && focused;
  React.useEffect(() => (shown ? dictationSession.composerShown(key) : undefined), [key, shown]);

  const hear = (message: Said): void => {
    if (message.type === 'pad:state') setUp(true);
    if (message.type === 'pad:dictate-visible') setInView(message.visible === true);
    if (message.type !== 'pad:dictate' || pad === null) return;
    if (message.action === 'start') {
      beginDictation({
        target: { key, draft: false, padId, label: pad.name },
        chatId: pad.chatId,
        editor: false,
        refused: () => postRef.current({ type: 'pad:dictation', status: 'done', text: '' }),
      });
      return;
    }
    if (useDictationSessionStore.getState().session?.target.key !== key) return;
    if (message.action === 'stop') void dictationSession.stop();
    if (message.action === 'cancel') dictationSession.cancel();
  };
  return { hear, reloading: () => setUp(false) };
}

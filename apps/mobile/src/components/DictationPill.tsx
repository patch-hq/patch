// The floating pill that shows a dictation whose words are going somewhere not
// on screen (spec/07 § Dictation into the composer — When the input is off
// screen; spec/15 § Dictation pill). Modelled on web's dictation pop-up: a dark
// pill with the live words — settled ones bright, the newest three dimmer —
// Keep and Discard, and Try again after a failed read. Tapping it goes back to
// the chat or draft the dictation started in. It appears only while that input
// is not showing, and goes the moment it is back.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Check, Mic, RotateCcw, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDictationSessionStore } from '../stores/dictationSessionStore';
import { openDictationTarget } from '../lib/dictationTarget';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';

/** How many of the newest words are shown dimmer: they may still change. */
export const DIM_WORDS = 3;

/** Split a transcript into the settled words and the newest (dimmer) ones. */
export function splitLiveWords(text: string): { settled: string; fresh: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const cut = Math.max(0, words.length - DIM_WORDS);
  return { settled: words.slice(0, cut).join(' '), fresh: words.slice(cut).join(' ') };
}

export function DictationPill(): React.ReactElement | null {
  const session = useDictationSessionStore((s) => s.session);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  if (!session || session.targetVisible) return null;

  const listening = session.phase === 'listening';
  const { settled, fresh } = splitLiveWords(session.partial);
  const { controls } = session;
  const button = (
    testID: string,
    label: string,
    onPress: () => void,
    icon: React.ReactElement,
  ): React.ReactElement => (
    <Pressable
      key={testID}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={{
        width: 40,
        height: 40,
        borderRadius: radii.pill,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: fixed.stripButton,
      }}
    >
      {icon}
    </Pressable>
  );
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: space.md,
        right: space.md,
        bottom: insets.bottom + 96,
      }}
    >
      <Pressable
        testID="dictation-pill"
        accessibilityRole="button"
        accessibilityLabel={`Dictating into ${session.target.label}. Open it.`}
        onPress={() => openDictationTarget(session.target, router)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          borderRadius: radii.pill,
          backgroundColor: fixed.stripGround,
          paddingVertical: space.sm,
          paddingLeft: space.md,
          paddingRight: space.sm,
          maxHeight: 220,
        }}
      >
        <Mic size={20} color={listening ? fixed.stripAccent : fixed.stripText} />
        <View style={{ flex: 1 }}>
          <Text
            testID="dictation-pill-text"
            numberOfLines={4}
            style={{ color: fixed.onShade, fontFamily: fonts.body, fontSize: 16 }}
          >
            {session.phase === 'error' ? (
              (session.error ?? '')
            ) : session.partial === '' ? (
              <Text style={{ color: fixed.onShade2 }}>
                {session.phase === 'transcribing' ? 'Transcribing…' : 'Listening…'}
              </Text>
            ) : (
              <>
                {settled}
                {settled && fresh ? ' ' : ''}
                <Text style={{ color: fixed.onShade2 }}>{fresh}</Text>
              </>
            )}
          </Text>
          <Text
            numberOfLines={1}
            style={{ color: fixed.stripText, fontFamily: fonts.body, fontSize: textMin }}
          >
            Into {session.target.label}
          </Text>
        </View>
        {session.phase === 'error' && controls.retry
          ? button(
              'dictation-pill-retry',
              'Try reading it again',
              () => controls.retry?.(),
              <RotateCcw size={18} color={fixed.onShade} />,
            )
          : null}
        {listening
          ? button(
              'dictation-pill-keep',
              'Keep what was said',
              () => controls.stop(),
              <Check size={18} color={fixed.onShade} />,
            )
          : null}
        {session.phase !== 'transcribing'
          ? button(
              'dictation-pill-discard',
              'Discard',
              () => controls.cancel(),
              <X size={18} color={fixed.onShade} />,
            )
          : null}
      </Pressable>
    </View>
  );
}

import React from 'react';
import { Pressable, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { Mic } from 'lucide-react-native';
import { useExperimental } from '@patch/client';
import { appendWords, registerWordSink } from '../../lib/dictationWords';
import { beginDictation } from '../../lib/beginDictation';
import { dictationSession, useDictationSessionStore } from '../../lib/dictationSession';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { ListeningRing } from '../composer/ListeningRing';
import { FIELD_BUTTON_SIZE, ICON_SIZE, ICON_STROKE } from '../composer/metrics';

/**
 * The free-text answer to a question: a box with the composer's mic in its corner. Dictating writes into this
 * box, never the composer, under a key of its own so the two never share a recording.
 */
export function OtherAnswerField({
  dictationKey,
  chatId,
  question,
  value,
  onChangeText,
  onFocusChange,
}: {
  /** Unique to this box: the app's one microphone session is addressed by it. */
  dictationKey: string;
  chatId: string;
  question: string;
  value: string;
  onChangeText(text: string): void;
  onFocusChange?(focused: boolean): void;
}): React.JSX.Element {
  const colors = useTheme();
  const dictationOn = useExperimental('experimentalDictation');
  const inputRef = React.useRef<TextInputInstance>(null);
  const session = useDictationSessionStore((s) =>
    s.session?.target.key === dictationKey ? s.session : null,
  );
  const valueRef = React.useRef(value);
  valueRef.current = value;
  const changeRef = React.useRef(onChangeText);
  changeRef.current = onChangeText;

  React.useEffect(() => {
    const unregister = registerWordSink(dictationKey, {
      take: (words) => changeRef.current(appendWords(valueRef.current, words)),
    });
    const unshow = dictationSession.composerShown(dictationKey);
    return () => {
      unregister();
      unshow();
      dictationSession.release(dictationKey);
    };
  }, [dictationKey]);

  const listening = session?.phase === 'listening';
  const transcribing = session?.phase === 'transcribing';
  const partial = listening ? (session?.partial ?? '') : '';
  const toggle = (): void => {
    if (transcribing) return;
    if (session) void dictationSession.stop();
    else
      beginDictation({
        target: { key: dictationKey, draft: false, label: 'Question' },
        chatId,
        editor: true,
        inputRef,
      });
  };

  return (
    <View
      style={{
        backgroundColor: colors.paperRaised,
        borderRadius: radii.radius,
        marginTop: space.sm,
      }}
    >
      <TextInput
        ref={inputRef}
        testID="question-other-input"
        accessibilityLabel={`Other answer for ${question}`}
        multiline
        autoFocus
        onFocus={() => onFocusChange?.(true)}
        onBlur={() => onFocusChange?.(false)}
        value={value}
        onChangeText={onChangeText}
        style={{
          ...typography.body,
          color: colors.ink,
          padding: space.sm,
          paddingRight: FIELD_BUTTON_SIZE + space.md,
          minHeight: 40,
        }}
      />
      {partial !== '' ? (
        <Text
          testID="question-other-partial"
          style={{
            ...typography.body,
            color: colors.ink3,
            fontStyle: 'italic',
            paddingHorizontal: space.sm,
            paddingBottom: space.sm,
            paddingRight: FIELD_BUTTON_SIZE + space.md,
          }}
        >
          {partial}
        </Text>
      ) : null}
      {dictationOn ? (
        <Pressable
          testID="question-other-mic"
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel={transcribing ? 'Transcribing…' : 'Dictate answer'}
          accessibilityState={{ disabled: transcribing }}
          // Never `disabled`: a disabled Pressable lets the tap fall through to the text field and raises the keyboard.
          style={{
            position: 'absolute',
            right: space.xs,
            bottom: space.xs,
            width: FIELD_BUTTON_SIZE,
            height: FIELD_BUTTON_SIZE,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ListeningRing active={listening} color={colors.red} />
          <Mic
            size={ICON_SIZE}
            strokeWidth={ICON_STROKE}
            color={transcribing ? colors.inkFaint : listening ? colors.red : colors.ink3}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

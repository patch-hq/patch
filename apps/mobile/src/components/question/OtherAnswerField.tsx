import React from 'react';
import { TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { insertDictation, useExperimental } from '@patch/client';
import { beginDictation } from '../../lib/beginDictation';
import { COMPOSER_MIN_HEIGHT, dictationMaxHeight } from '../../lib/composerHeight';
import { dictationSession, useDictationSessionStore } from '../../lib/dictationSession';
import { appendWords, registerWordSink } from '../../lib/dictationWords';
import { radii, space, useTheme } from '../../lib/theme';
import { DictationMirror } from '../composer/DictationMirror';
import { FieldMic } from '../composer/FieldMic';
import { FIELD_PAD_SIDE, FIELD_TEXT } from '../composer/metrics';

/**
 * The free-text answer to a question. It dictates under a key of its own, so
 * the words land here and never in the composer; like a message being edited,
 * they have nowhere to go once the box has gone, so closing it releases the mic.
 */
export function OtherAnswerField({
  dictationKey,
  chatId,
  question,
  value,
  onChangeText,
  onSubmit,
  onFocusChange,
}: {
  dictationKey: string;
  chatId: string;
  question: string;
  value: string;
  onChangeText(text: string): void;
  /** Send was pressed mid-dictation and the words have landed: `text` is the whole answer. */
  onSubmit(text: string): void;
  onFocusChange?(focused: boolean): void;
}): React.JSX.Element {
  const colors = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const dictationOn = useExperimental('experimentalDictation');
  const inputRef = React.useRef<TextInputInstance>(null);
  const session = useDictationSessionStore((s) =>
    s.session?.target.key === dictationKey ? s.session : null,
  );
  const [caret, setCaret] = React.useState(value.length);
  const latest = React.useRef({ value, caret, onChangeText, onSubmit });
  latest.current = { value, caret, onChangeText, onSubmit };

  React.useEffect(() => {
    const unregister = registerWordSink(dictationKey, {
      take(words, where) {
        const cur = latest.current;
        const text =
          where === 'end'
            ? appendWords(cur.value, words)
            : insertDictation(cur.value, cur.caret, words).text;
        cur.value = text;
        cur.onChangeText(text);
      },
      submit() {
        const { value: text, onSubmit: send } = latest.current;
        if (text.trim() !== '') send(text);
      },
    });
    const hide = dictationSession.composerShown(dictationKey);
    return () => {
      unregister();
      hide();
      dictationSession.release(dictationKey);
    };
  }, [dictationKey]);

  const listening = session?.phase === 'listening';
  const micState = listening ? 'recording' : session ? 'transcribing' : 'idle';
  const at = Math.min(caret, value.length);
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
        onSelectionChange={(e) => setCaret(e.nativeEvent.selection.start)}
        style={{
          ...(session
            ? { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0, opacity: 0 }
            : { minHeight: COMPOSER_MIN_HEIGHT }),
          ...FIELD_TEXT,
          color: colors.ink,
          paddingLeft: space.md,
          paddingRight: FIELD_PAD_SIDE,
          paddingVertical: space.sm,
        }}
      />
      {session ? (
        <DictationMirror
          before={value.slice(0, at)}
          after={value.slice(at)}
          partial={session.partial}
          maxHeight={dictationMaxHeight(windowHeight)}
          padLeft={space.md}
          padRight={FIELD_PAD_SIDE}
        />
      ) : null}
      {dictationOn ? (
        <FieldMic
          state={micState}
          listening={listening}
          label="Dictate answer"
          testID="question-other-mic"
          onPress={() => {
            if (listening) void dictationSession.stop();
            else if (!session)
              beginDictation({
                target: { key: dictationKey, draft: false, label: 'Question' },
                chatId,
                editor: true,
                inputRef,
              });
          }}
        />
      ) : null}
    </View>
  );
}

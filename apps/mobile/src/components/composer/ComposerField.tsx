import React from 'react';
import MarkdownTextInput from '@expensify/react-native-live-markdown/src/MarkdownTextInput';
import { Keyboard, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { errorCopy } from '@patch/wire';
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  dictationMaxHeight,
} from '../../lib/composerHeight';
import { extractLongPaste } from '../../lib/longPaste';
import { receiveImagePaste } from '../../lib/nativePaste';
import { space, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { AddButton } from './AddButton';
import { chipMarkdownStyle, makeChipParser } from './chipParser';
import { DictationMirror } from './DictationMirror';
import { MicButton } from './MicButton';
import { FIELD_TEXT, FIELD_PAD_SIDE, FIELD_RADIUS } from './metrics';
import type { Attachments } from './useAttachments';
import type { ComposerDraft } from './useComposerDraft';
import type { useDictation } from './useDictation';
import type { SlashMenu } from './useSlashMenu';

/** The text input, drawing each completed `/<skill>` as a pill, with its in-field + and mic and the mirror painted over it while dictating. */
export function ComposerField({
  chatId,
  inputRef,
  d,
  slash,
  dictation,
  att,
  editing,
  autoFocus,
  resolving,
  placeholder,
  hostDisabled,
  hostDisabledReason,
  dictationOn,
}: {
  chatId: string;
  inputRef: React.RefObject<TextInputInstance | null>;
  d: ComposerDraft;
  slash: SlashMenu;
  dictation: ReturnType<typeof useDictation>;
  att: Attachments;
  editing: boolean;
  autoFocus: boolean;
  resolving: boolean;
  placeholder: string;
  hostDisabled: boolean;
  hostDisabledReason: string | null;
  dictationOn: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const [laidOut, setLaidOut] = React.useState(false);
  const { livePreviewOn } = dictation;
  const parser = React.useMemo(
    () => makeChipParser(slash.chipNames, slash.providerCommands),
    [slash.chipNames, slash.providerCommands],
  );
  const markdownStyle = React.useMemo(() => chipMarkdownStyle(colors), [colors]);
  // The keyboard is away while dictating, so the field may take far more of the
  // screen than its typing cap before the words start scrolling.
  const maxHeight = livePreviewOn ? dictationMaxHeight(windowHeight) : COMPOSER_MAX_HEIGHT;
  const padLeft = editing ? space.md : FIELD_PAD_SIDE;

  // Android's back button hides the keyboard but leaves the input focused, and a
  // focused composer holds back drafts from other surfaces: hiding the keyboard is leaving the field.
  React.useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidHide', () => {
      if (inputRef.current?.isFocused()) inputRef.current.blur();
    });
    return () => sub.remove();
  }, []);

  // Attached once the input has laid out: on the New Architecture the native
  // view does not exist before then ("no mounted view for tag").
  React.useEffect(
    () =>
      laidOut
        ? receiveImagePaste(inputRef.current, {
            onImages: (files) => att.add(files),
            onError: (message) =>
              useUiStore.getState().pushError(errorCopy.failed('paste'), { detail: message }),
          })
        : undefined,
    [chatId, laidOut],
  );

  const split = React.useMemo(() => {
    const pos = Math.min(d.cursorPos, d.body.length);
    return { before: d.body.slice(0, pos), after: d.body.slice(pos) };
  }, [d.body, d.cursorPos]);

  return (
    <View
      testID="composer-input-row"
      style={{
        position: 'relative',
        backgroundColor: colors.paperRaised,
        borderRadius: FIELD_RADIUS,
      }}
    >
      <MarkdownTextInput
        ref={inputRef}
        parser={parser}
        markdownStyle={markdownStyle}
        onPressIn={slash.pressIn}
        onPress={slash.press}
        onLayout={() => setLaidOut(true)}
        autoFocus={autoFocus || editing}
        {...(editing ? { testID: 'queued-edit-input' } : {})}
        value={d.body}
        onChangeText={(text) => {
          // A long paste becomes a document attachment (spec/15 § Composer).
          const pasted = editing ? null : extractLongPaste(d.body, text);
          if (pasted !== null) {
            void att.attachPastedText(pasted.inserted);
            text = pasted.remaining;
          }
          d.typed(text);
        }}
        {...(d.forcedSelection ? { selection: d.forcedSelection } : {})}
        onSelectionChange={(e) => {
          const { start, end } = e.nativeEvent.selection;
          d.selectionChanged(start, end);
          slash.caretMoved(start, end);
        }}
        onKeyPress={(e) => slash.keyPressed(e.nativeEvent.key)}
        onFocus={d.focused}
        onBlur={d.blurred}
        editable={!resolving}
        multiline
        scrollEnabled
        // The mirror draws the live words in the same box, so a placeholder would sit on top of them.
        placeholder={livePreviewOn ? undefined : placeholder}
        placeholderTextColor={colors.ink3}
        style={{
          // Grows upward between these bounds, so the bottom edge stays put. While
          // dictating the mirror is the only text drawn and the input lies invisible
          // under it. Transparent ink is not enough: Android goes on drawing the old
          // text and its spellcheck underlines out of step with the mirror.
          ...(livePreviewOn
            ? { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0, opacity: 0 }
            : { minHeight: COMPOSER_MIN_HEIGHT, maxHeight }),
          paddingLeft: padLeft,
          paddingRight: FIELD_PAD_SIDE,
          paddingVertical: space.sm,
          color: colors.ink,
          ...FIELD_TEXT,
        }}
      />
      {livePreviewOn ? (
        <DictationMirror
          {...split}
          partial={dictation.livePartial}
          maxHeight={maxHeight}
          padLeft={padLeft}
          padRight={FIELD_PAD_SIDE}
        />
      ) : null}
      <MicButton
        dictation={dictation}
        shown={dictationOn}
        disabled={hostDisabled}
        disabledReason={hostDisabledReason}
      />
      {editing ? null : (
        <AddButton
          att={att}
          slash={slash}
          disabled={hostDisabled}
          disabledReason={hostDisabledReason}
          resolving={resolving}
        />
      )}
    </View>
  );
}

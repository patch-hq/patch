// The text input and what is drawn over it (spec/15 § Composer): the live
// dictation mirror, the skill-chip mirror, the mic inside the field's
// bottom-right corner and the + inside its bottom-left.

import React from 'react';
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Mic, Plus } from 'lucide-react-native';
import { warmDictation } from '../../lib/dictation';
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  DICTATION_FADE_BANDS,
  DICTATION_FADE_BAND_HEIGHT,
} from '../../lib/composerHeight';
import { radii, space, useTheme } from '../../lib/theme';
import {
  FIELD_MIC_ICON_SIZE,
  FIELD_MIC_INSET,
  FIELD_MIC_SIZE,
  FIELD_PAD_RIGHT,
  ICON_STROKE,
  FIELD_CONTROL_HIT_SLOP,
  MIC_PRESS_RETENTION,
} from './constants';
import { useHostGate } from './useHostGate';
import type { useComposerDictation } from './useComposerDictation';
import type { useComposerMenus } from './useComposerMenus';

export interface FieldProps {
  dictation: ReturnType<typeof useComposerDictation>;
  menus: ReturnType<typeof useComposerMenus>;
  inputRef: React.RefObject<React.ElementRef<typeof TextInput> | null>;
  body: string;
  autoFocus: boolean;
  edit: boolean;
  dictationOn: boolean;
  forcedSelection: { start: number; end: number } | null;
  showChipMirror: boolean;
  onChangeText(text: string): void;
  onSelectionChange(start: number, end: number): void;
  onBackspaceChip(): void;
  onFocus(): void;
  onBlur(): void;
  onLaidOut(): void;
  onAdd(): void;
}

export function ComposerField(props: FieldProps): React.ReactElement {
  const colors = useTheme();
  const {
    dictation,
    menus,
    inputRef,
    body,
    autoFocus,
    edit,
    dictationOn,
    forcedSelection,
    showChipMirror,
  } = props;
  const { disabled, disabledReason, linkDown, linkReason } = useHostGate();
  const {
    micState,
    livePartial,
    livePreviewOn,
    liveSplit,
    inputMaxHeight,
    mirrorScrollRef,
    mirrorStickRef,
    mirrorHeightRef,
    mirrorOverflows,
    setMirrorOverflows,
    inputScrollY,
    setInputScrollY,
    commitDictation,
    beginDictation,
    dictModeOn,
    stopDictationMode,
    setMicMenuOpen,
    fieldPadLeft,
  } = dictation;
  const { renderChipMirror } = menus;
  return (
    <>
      <View testID="composer-input-row" style={{ position: 'relative' }}>
        <TextInput
          ref={inputRef}
          onLayout={props.onLaidOut}
          autoFocus={autoFocus}
          {...(edit ? { testID: 'queued-edit-input' } : {})}
          value={body}
          onChangeText={props.onChangeText}
          {...(forcedSelection ? { selection: forcedSelection } : {})}
          onSelectionChange={(e) =>
            props.onSelectionChange(e.nativeEvent.selection.start, e.nativeEvent.selection.end)
          }
          onKeyPress={(e) => {
            if (e.nativeEvent.key === 'Backspace') props.onBackspaceChip();
          }}
          onFocus={props.onFocus}
          onBlur={props.onBlur}
          // Typing stays possible while the link is down — only SENDING
          // gates on `linkDown` (Todoist 6hWrcpCQFqXGJpF6).
          multiline
          scrollEnabled
          onScroll={(e) => setInputScrollY(e.nativeEvent.contentOffset.y)}
          // While a dictation is running the input is painted over by the
          // mirror above, and the placeholder — drawn by the TextInput, in the
          // same box — renders THROUGH it on an empty draft, so the two
          // strings sit on top of each other (Todoist 6hVPGMcWfgcW6256:
          // "when voice note is recording, placeholder should disappear, its
          // writing on top"). Nothing about an empty input needs naming while
          // the user is talking into it.
          placeholder={
            livePreviewOn ? undefined : linkDown ? (linkReason ?? 'Disconnected…') : 'Message'
          }
          placeholderTextColor={colors.ink3}
          style={{
            // Grows upward with the content between these two bounds — the
            // list above is `flex: 1`, so the height the field takes is height
            // the transcript gives up and the composer's bottom edge stays put
            // (spec/15 § Composer). Past the cap it scrolls internally.
            // While dictating, the words are drawn by the mirror, not held by
            // the input, so grow to the mirror's height like typing would.
            // While dictating the input fills the in-flow mirror instead
            // (absolute), so its height is the mirror's, in the same pass.
            ...(livePreviewOn
              ? { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 }
              : { minHeight: COMPOSER_MIN_HEIGHT, maxHeight: inputMaxHeight }),
            paddingLeft: fieldPadLeft,
            paddingRight: FIELD_PAD_RIGHT,
            paddingVertical: space.sm,
            backgroundColor: colors.paper,
            borderWidth: 1,
            borderColor: colors.lineSoft,
            borderRadius: radii.lg,
            color: livePreviewOn || showChipMirror ? 'transparent' : colors.ink,
            fontSize: 16,
          }}
        />
        {/* Drawn AFTER the input: the input has an opaque `paper` background, so
            a mirror mounted before it is painted over and the live words are
            invisible (Todoist 6hj4XRHrpRCQp8Fc). */}
        {/* Live-dictation preview (Todoist 6hHGqGVpJqfcXPmm): a mirror of the
              input showing the committed draft in normal ink plus the
              in-progress transcript on a tint, sitting
              behind a text-transparent TextInput so the real input still owns
              the cursor/selection/editing throughout the recording (spec/07 §
              "Dictation into the composer" — "the input stays
              focusable/editable throughout"). Only mounted while there's
              something to preview, so idle typing is unaffected. */}
        {livePreviewOn ? (
          // A scroll view, not a clipped box: past the cap the view follows the
          // newest words to the bottom, and the user can scroll up through the
          // rest. Scrolling up stops the follow; reaching the bottom resumes it.
          // In flow: this sets the box's height, the input sits over it.
          <ScrollView
            testID="dictation-mirror-scroll"
            ref={mirrorScrollRef}
            style={{
              minHeight: COMPOSER_MIN_HEIGHT,
              maxHeight: inputMaxHeight,
            }}
            nestedScrollEnabled
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              mirrorStickRef.current =
                contentOffset.y + layoutMeasurement.height >= contentSize.height - 24;
            }}
            scrollEventThrottle={32}
            onLayout={(e) => {
              mirrorHeightRef.current = e.nativeEvent.layout.height;
            }}
            onContentSizeChange={(_w, h) => {
              setMirrorOverflows(h > mirrorHeightRef.current + 1);
              if (mirrorStickRef.current) mirrorScrollRef.current?.scrollToEnd({ animated: false });
            }}
          >
            <View style={{ minHeight: COMPOSER_MIN_HEIGHT, justifyContent: 'flex-end' }}>
              <Text
                testID="dictation-preview"
                style={{
                  paddingLeft: fieldPadLeft + 1,
                  paddingRight: FIELD_PAD_RIGHT + 1,
                  paddingVertical: space.sm + 1,
                  fontSize: 16,
                }}
              >
                <Text style={{ color: colors.ink }}>{liveSplit.before}</Text>
                {liveSplit.lead}
                <Text
                  testID="dictation-live-words"
                  style={{ color: colors.ink3, fontStyle: 'italic' }}
                >
                  {livePartial}
                </Text>
                {liveSplit.trail}
                <Text style={{ color: colors.ink }}>{liveSplit.after}</Text>
              </Text>
            </View>
          </ScrollView>
        ) : showChipMirror ? (
          // spec/15 § Skill autocomplete — chips: the same text-transparent-
          // TextInput trick as the dictation preview above, generalised: the
          // real input keeps the cursor and every editing gesture, and this
          // mirror draws the draft back over it with each completed
          // `/<skill>` boxed and tappable instead of plain.
          <View
            pointerEvents="box-none"
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: 0,
              minHeight: COMPOSER_MIN_HEIGHT,
              maxHeight: COMPOSER_MAX_HEIGHT,
              overflow: 'hidden',
            }}
          >
            <Text
              testID="chip-mirror"
              style={{
                paddingLeft: fieldPadLeft + 1,
                paddingRight: FIELD_PAD_RIGHT + 1,
                paddingVertical: space.sm + 1,
                fontSize: 16,
                color: colors.ink,
                transform: [{ translateY: -inputScrollY }],
              }}
            >
              {renderChipMirror()}
            </Text>
          </View>
        ) : null}
        {livePreviewOn && mirrorOverflows ? (
          // Fades the oldest words out at the top edge: paper-coloured bands of
          // falling opacity, so the stream stays visible without needing height.
          <View
            testID="dictation-fade"
            pointerEvents="none"
            style={{ position: 'absolute', left: 1, right: 1, top: 1 }}
          >
            {DICTATION_FADE_BANDS.map((opacity) => (
              <View
                key={opacity}
                style={{
                  height: DICTATION_FADE_BAND_HEIGHT,
                  backgroundColor: colors.paper,
                  opacity,
                }}
              />
            ))}
          </View>
        ) : null}
        {/* Drawn after both mirrors so it sits on top of them and stays
            tappable. */}
        {dictationOn ? (
          <Pressable
            onPressIn={() => {
              if (disabled) return;
              // A press-in lands ~350ms before onLongPress, so this is a free
              // second chance to warm the audio plane if the mount-time attempt
              // ran before the permission existed.
              void warmDictation().catch(() => undefined);
            }}
            onPress={() => {
              if (disabled || micState === 'transcribing') return;
              if (dictModeOn) stopDictationMode();
              else if (micState !== 'idle') void commitDictation();
              else void beginDictation();
            }}
            onLongPress={() => {
              if (disabled) return;
              if (dictModeOn) stopDictationMode();
              else if (micState === 'idle') setMicMenuOpen(true);
            }}
            // Never `disabled`: a disabled Pressable lets the tap fall through
            // to the text field, which brings the keyboard up — the thing a
            // dictation must never do (spec/15 § Composer). It owns the whole
            // corner the field keeps clear for it, for the same reason.
            delayLongPress={350}
            hitSlop={FIELD_CONTROL_HIT_SLOP}
            pressRetentionOffset={MIC_PRESS_RETENTION}
            testID="composer-mic"
            style={{
              position: 'absolute',
              right: 0,
              bottom: 0,
              width: FIELD_PAD_RIGHT,
              height: COMPOSER_MIN_HEIGHT,
              alignItems: 'center',
              justifyContent: 'center',
            }}
            accessibilityRole="button"
            accessibilityState={{ disabled: disabled || micState === 'transcribing' }}
            accessibilityLabel={
              disabled
                ? `Dictate unavailable — ${disabledReason ?? 'disconnected'}`
                : micState === 'transcribing'
                  ? 'Transcribing…'
                  : 'Dictate into message'
            }
          >
            {({ pressed }) => (
              <View
                style={{
                  width: FIELD_MIC_SIZE,
                  height: FIELD_MIC_SIZE,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: FIELD_MIC_SIZE / 2,
                  backgroundColor: pressed ? colors.divider : 'transparent',
                }}
              >
                <ListeningRing active={micState === 'recording' || dictModeOn} color={colors.red} />
                <Mic
                  size={FIELD_MIC_ICON_SIZE}
                  strokeWidth={ICON_STROKE}
                  color={
                    disabled || micState === 'transcribing'
                      ? colors.inkFaint
                      : micState === 'recording' || dictModeOn
                        ? colors.red
                        : colors.ink3
                  }
                />
              </View>
            )}
          </Pressable>
        ) : null}
        {/* + (spec/15 § Composer): what goes INTO the message — camera, photo,
            any file, sketch — at the field's bottom-left, the mirror of the
            mic. Stays usable mid-dictation; the cancel ✕ lives at the right of
            the listening strip above. */}
        {edit ? null : (
          <>
            <Pressable
              testID="composer-add"
              onPress={props.onAdd}
              disabled={disabled}
              hitSlop={FIELD_CONTROL_HIT_SLOP}
              style={({ pressed }) => ({
                position: 'absolute',
                left: FIELD_MIC_INSET,
                bottom: FIELD_MIC_INSET,
                width: FIELD_MIC_SIZE,
                height: FIELD_MIC_SIZE,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: FIELD_MIC_SIZE / 2,
                backgroundColor: pressed ? colors.divider : 'transparent',
              })}
              accessibilityRole="button"
              accessibilityLabel={
                disabled
                  ? `Attach unavailable — ${disabledReason ?? 'disconnected'}`
                  : 'Add to message'
              }
            >
              <Plus
                size={FIELD_MIC_ICON_SIZE}
                strokeWidth={ICON_STROKE}
                color={disabled ? colors.inkFaint : colors.ink3}
              />
            </Pressable>
          </>
        )}
      </View>
    </>
  );
}

/** A soft ring that swells and fades behind the mic while it is listening. */
function ListeningRing({
  active,
  color,
}: {
  active: boolean;
  color: string;
}): React.ReactElement | null {
  const t = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!active) return;
    t.setValue(0);
    const loop = Animated.loop(
      Animated.timing(t, {
        toValue: 1,
        duration: 1200,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, t]);
  if (!active) return null;
  return (
    <Animated.View
      testID="mic-listening-ring"
      pointerEvents="none"
      style={{
        position: 'absolute',
        width: FIELD_MIC_SIZE,
        height: FIELD_MIC_SIZE,
        borderRadius: FIELD_MIC_SIZE / 2,
        backgroundColor: color,
        opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.28, 0] }),
        transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.15] }) }],
      }}
    />
  );
}

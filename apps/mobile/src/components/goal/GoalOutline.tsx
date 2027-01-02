import React from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type LayoutRectangle,
  type ScrollViewInstance,
  type TextInputInstance,
} from 'react-native';
import { Check, IndentDecrease, IndentIncrease, type LucideIcon } from 'lucide-react-native';
import { useRouter, type Href } from 'expo-router';
import {
  goalLineStates,
  goalNote,
  goalStep,
  removeLine,
  shiftLine,
  tickLine,
  typeInLine,
  type GoalLineState,
  type GoalSetView,
} from '@patch/wire';
import { newGoalLineId, useGoalOutline } from '@patch/client';
import { fonts, radii, space, TAP_TARGET, typography, useTheme } from '../../lib/theme';
import { Spinner } from '../ui/Spinner';

const STATE_LABEL: Record<GoalLineState, string> = {
  todo: 'To do',
  working: 'Working',
  reviewing: 'Reviewing',
  waiting: 'Waiting',
  done: 'Done',
};

const MARK = 18;
const INDENT = 24;

function Mark({ state, onPress }: { state: GoalLineState; onPress: () => void }) {
  const colors = useTheme();
  const ink = {
    todo: colors.ink3,
    working: colors.waiting,
    reviewing: colors.leaf,
    waiting: colors.permission,
    done: colors.leaf,
  }[state];
  return (
    <Pressable
      testID={`goal-mark-${state}`}
      accessibilityRole="button"
      accessibilityLabel={STATE_LABEL[state]}
      hitSlop={{ left: space.lg, right: space.xs, top: 13, bottom: 13 }}
      onPress={onPress}
      style={{
        width: MARK,
        height: MARK,
        marginTop: 2,
        borderRadius: radii.pill,
        borderWidth: state === 'reviewing' ? 0 : state === 'todo' ? 1.5 : 2,
        borderColor: ink,
        backgroundColor: state === 'done' ? ink : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {state === 'done' ? <Check size={11} strokeWidth={3} color={colors.onAccent} /> : null}
      {state === 'reviewing' ? <Spinner size={MARK} color={ink} /> : null}
      {state === 'working' || state === 'waiting' ? (
        <View style={{ width: 8, height: 8, borderRadius: radii.pill, backgroundColor: ink }} />
      ) : null}
    </Pressable>
  );
}

function BarButton({
  icon: Icon,
  label,
  testID,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  testID: string;
  onPress: () => void;
}) {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        width: TAP_TARGET,
        height: TAP_TARGET,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon size={20} color={colors.ink2} />
    </Pressable>
  );
}

/** The goal's steps as one outline to type in. While a line is being edited, the bar above the keyboard moves it in or out. */
export function GoalOutline({
  chatId,
  set,
  onLeave,
}: {
  chatId: string;
  set: GoalSetView | null;
  onLeave: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const { lines, edit } = useGoalOutline(chatId, set);
  const states = React.useMemo(() => goalLineStates(set), [set]);
  const note = set && goalNote(set);
  const current = set && goalStep(set).id;
  const [editing, setEditing] = React.useState<string | null>(null);
  const [focus, setFocus] = React.useState<{ id: string } | null>(null);

  const fields = React.useRef(new Map<string, TextInputInstance>());
  const scroll = React.useRef<ScrollViewInstance>(null);
  const places = React.useRef(new Map<string, LayoutRectangle>());
  const view = React.useRef({ top: 0, height: 0 });
  const opened = React.useRef(false);

  React.useLayoutEffect(() => {
    if (focus) fields.current.get(focus.id)?.focus();
  }, [focus]);

  /** Scrolls only as far as it takes to show the line whole. */
  const reveal = (id: string | null): void => {
    const place = id === null ? undefined : places.current.get(id);
    if (!place || view.current.height === 0) return;
    const { top, height } = view.current;
    const over = place.y + place.height - (top + height);
    if (place.y < top) scroll.current?.scrollTo({ y: place.y, animated: false });
    else if (over > 0) scroll.current?.scrollTo({ y: top + over, animated: false });
  };
  const placed = (id: string, place: LayoutRectangle): void => {
    places.current.set(id, place);
    if (id === editing) reveal(id);
    if (id !== current || opened.current) return;
    opened.current = true;
    scroll.current?.scrollTo({ y: Math.max(0, place.y - 2 * TAP_TARGET), animated: false });
  };

  const typed = (id: string, text: string): void => {
    const next = typeInLine(lines, id, text, newGoalLineId);
    edit(next.lines);
    if (next.lines.length !== lines.length) setFocus({ id: next.focus });
  };
  const remove = (id: string): void => {
    const next = removeLine(lines, id);
    // The next line takes the keyboard before this one goes, so it never drops and comes back.
    fields.current.get(next.focus)?.focus();
    edit(next.lines);
  };

  return (
    <>
      <ScrollView
        ref={scroll}
        testID="goal-outline"
        keyboardShouldPersistTaps="handled"
        style={{ flexShrink: 1 }}
        scrollEventThrottle={16}
        onScroll={(e) => (view.current.top = e.nativeEvent.contentOffset.y)}
        onLayout={(e) => {
          view.current.height = e.nativeEvent.layout.height;
          reveal(editing);
        }}
      >
        {lines.map((line) => {
          const state =
            line.done === undefined ? (states.get(line.id) ?? 'todo') : line.done ? 'done' : 'todo';
          const live = state !== 'todo' && state !== 'done';
          return (
            <View
              key={line.id}
              testID={`goal-line-${state}`}
              onLayout={(e) => placed(line.id, e.nativeEvent.layout)}
              style={{ marginLeft: line.depth * INDENT }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  gap: space.sm + 2,
                  paddingVertical: space.sm,
                  paddingHorizontal: space.xs,
                  borderRadius: radii.radius,
                  backgroundColor: editing === line.id ? colors.accentTint : 'transparent',
                }}
              >
                <Mark
                  state={state}
                  onPress={() => edit(tickLine(lines, line.id, state !== 'done'))}
                />
                <TextInput
                  ref={(field) => {
                    if (field) fields.current.set(line.id, field);
                    else fields.current.delete(line.id);
                  }}
                  testID="goal-text"
                  accessibilityLabel={line.depth === 0 ? 'Step' : 'Sub-step'}
                  multiline
                  scrollEnabled={false}
                  autoFocus={set === null && lines.length === 1}
                  placeholder={lines.length === 1 ? 'What should get done?' : ''}
                  placeholderTextColor={colors.ink3}
                  selectionColor={colors.leaf}
                  value={line.text}
                  onChangeText={(text) => typed(line.id, text)}
                  onKeyPress={(e) => {
                    if (e.nativeEvent.key === 'Backspace' && line.text === '') remove(line.id);
                  }}
                  onFocus={() => {
                    setEditing(line.id);
                    reveal(line.id);
                  }}
                  onBlur={() => setEditing((id) => (id === line.id ? null : id))}
                  style={{
                    flex: 1,
                    padding: 0,
                    ...typography.secondary,
                    fontFamily: live ? fonts.bodyBold : fonts.body,
                    color: state === 'done' ? colors.ink3 : colors.ink,
                    textAlignVertical: 'top',
                  }}
                />
              </View>
              {note && line.id === current ? (
                <Text
                  testID="goal-note"
                  style={{
                    ...typography.secondary,
                    color: colors.ink2,
                    marginLeft: MARK + space.sm + space.xs + 2,
                    marginBottom: space.xs,
                  }}
                >
                  <Text style={{ fontFamily: fonts.bodyBold }}>{note.label}</Text> {note.text}
                  {note.judgeChatId !== null ? (
                    <Text
                      testID="goal-judge-open"
                      accessibilityRole="link"
                      onPress={() => {
                        onLeave();
                        router.push(`/chats/${note.judgeChatId}` as Href);
                      }}
                      style={{ color: colors.leaf, textDecorationLine: 'underline' }}
                    >
                      {'  View review'}
                    </Text>
                  ) : null}
                </Text>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      {editing !== null ? (
        <View
          testID="goal-keys"
          style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.divider }}
        >
          <BarButton
            icon={IndentDecrease}
            label="Move out"
            testID="goal-outdent"
            onPress={() => edit(shiftLine(lines, editing, -1))}
          />
          <BarButton
            icon={IndentIncrease}
            label="Move in"
            testID="goal-indent"
            onPress={() => edit(shiftLine(lines, editing, 1))}
          />
        </View>
      ) : null}
    </>
  );
}

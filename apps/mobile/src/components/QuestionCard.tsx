// The inline card for an `AskUserQuestion` permission request (mirrors `packages/web/src/components/QuestionCard.tsx`,
// deliberately duplicated rather than shared, same convention as `toolsCatalog.ts`).
//
// The agent asking the user to choose is NOT an approval: "Approve" returns no answer at all, so the agent
// carries on having asked and heard nothing. This card renders what was asked and returns the selections
// through `approve_with_edits`. Cancel is a real deny.

import React, { useMemo, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { ChatEventEntry } from '../stores/chatStore';
import { joinAnswer, parseAskUserQuestion, parseStoredAnswer, type AskQuestion } from '@patch/wire';
import { radii, space, typography, useTheme } from '../lib/theme';
import { Group } from './ui/Group';
import { Row } from './ui/Row';
import { SectionHeader } from './ui/SectionHeader';
import { StateChip } from './ui/StateChip';
import { QuestionCountdown } from './QuestionCountdown';
import { useQuestionActivity } from './useQuestionActivity';

/** The label of the free-text escape hatch Claude Code always offers. */
const OTHER = 'Other';

export function QuestionCard({
  entry,
  onAnswer: answerRequest,
  onCancel: cancelRequest,
  onActivity,
  onInputFocusChange,
}: {
  entry: ChatEventEntry;
  onAnswer(requestId: string, answers: Record<string, string>): void;
  onCancel(requestId: string): void;
  /** The user is picking/typing — keeps the host's question window open. */
  onActivity?(): void;
  /** The free-text answer box gained or lost focus — the chat list stops re-pinning to the newest message while it has focus. */
  onInputFocusChange?(focused: boolean): void;
}): React.JSX.Element {
  const colors = useTheme();
  const questions = useMemo(() => parseAskUserQuestion(entry.toolArgs), [entry.toolArgs]);
  // One decision per request: a double tap lands twice before the card re-renders as resolved.
  const decidedRef = useRef<string | null>(null);
  const decide = (requestId: string): boolean => {
    if (decidedRef.current === requestId) return false;
    decidedRef.current = requestId;
    return true;
  };
  const onAnswer = (requestId: string, answers: Record<string, string>): void => {
    if (decide(requestId)) answerRequest(requestId, answers);
  };
  const onCancel = (requestId: string): void => {
    if (decide(requestId)) cancelRequest(requestId);
  };

  if (questions === null) {
    // An unreadable question is never downgraded to an approve/deny: Cancel is the only way out.
    return (
      <View testID="question-card" style={{ marginBottom: space.sm, position: 'relative' }}>
        {entry.permissionExpiry && !entry.permissionResolved ? (
          <QuestionCountdown expiry={entry.permissionExpiry} />
        ) : null}
        <Group>
          <Row
            title="The agent asked a question this app could not read. Cancel it and ask the agent to try again."
            titleTestID="question-parse-error"
            titleColor={colors.red}
          />
        </Group>
        <QuestionFooter entry={entry} onCancel={onCancel} />
      </View>
    );
  }

  return (
    <QuestionForm
      entry={entry}
      questions={questions}
      onAnswer={onAnswer}
      onCancel={onCancel}
      onActivity={onActivity}
      onInputFocusChange={onInputFocusChange}
    />
  );
}

function QuestionFooter({
  entry,
  onCancel,
  submit,
}: {
  entry: ChatEventEntry;
  onCancel(requestId: string): void;
  submit?: { disabled: boolean; onPress(): void };
}): React.JSX.Element | null {
  const colors = useTheme();
  const resolved = entry.permissionResolved;
  if (resolved) {
    return (
      <View testID="permission-outcome" style={{ marginTop: space.sm }}>
        <StateChip tone={resolved === 'approve' && !entry.permissionCancelled ? 'ok' : 'quiet'}>
          {resolved === 'approve'
            ? entry.permissionCancelled
              ? 'Not received: the question had timed out'
              : 'Answered'
            : 'Cancelled'}
        </StateChip>
      </View>
    );
  }
  if (!entry.requestId) return null;
  const requestId = entry.requestId;
  return (
    <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
      {submit ? (
        <Pressable
          testID="question-submit"
          disabled={submit.disabled}
          onPress={submit.onPress}
          style={{
            flex: 1,
            backgroundColor: submit.disabled ? colors.divider : colors.leaf,
            borderRadius: radii.md,
            paddingVertical: space.md,
            alignItems: 'center',
          }}
        >
          <Text style={{ ...typography.label, color: colors.onAccent }}>Send answer</Text>
        </Pressable>
      ) : null}
      <Pressable
        testID="question-cancel"
        onPress={() => onCancel(requestId)}
        style={{
          flex: submit ? undefined : 1,
          paddingVertical: space.md,
          paddingHorizontal: space.md,
          borderRadius: radii.md,
          backgroundColor: colors.paperRaised,
          alignItems: 'center',
        }}
      >
        <Text style={{ ...typography.label, color: colors.ink }}>Cancel</Text>
      </Pressable>
    </View>
  );
}

function OptionIndicator({
  multiSelect,
  on,
}: {
  multiSelect: boolean;
  on: boolean;
}): React.JSX.Element {
  const colors = useTheme();
  const size = 18;
  return (
    <View
      testID="question-indicator"
      style={{
        width: size,
        height: size,
        borderRadius: multiSelect ? 4 : size / 2,
        borderWidth: 2,
        borderColor: on ? colors.leaf : colors.divider,
        backgroundColor: on ? colors.leaf : 'transparent',
      }}
    />
  );
}

function QuestionForm({
  entry,
  questions,
  onAnswer,
  onCancel,
  onActivity,
  onInputFocusChange,
}: {
  entry: ChatEventEntry;
  questions: AskQuestion[];
  onAnswer(requestId: string, answers: Record<string, string>): void;
  onCancel(requestId: string): void;
  onActivity: (() => void) | undefined;
  onInputFocusChange: ((focused: boolean) => void) | undefined;
}): React.JSX.Element {
  const colors = useTheme();
  const resolved = entry.permissionResolved;
  const requestId = entry.requestId;
  // `otherOn` is separate from the text so an empty `Other` still counts as chosen-but-unanswered.
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [otherOn, setOtherOn] = useState<Record<string, boolean>>({});
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  useQuestionActivity(
    !resolved,
    [picked, otherOn, otherText],
    onActivity,
    entry.permissionExpiry?.windowMs,
  );

  // A resolved card redraws from the store's durable `permissionAnswers`; the state above is gone on remount.
  const storedAnswers = entry.permissionAnswers;
  const resolvedDisplay = useMemo(() => {
    if (!storedAnswers) return null;
    const p: Record<string, string[]> = {};
    const o: Record<string, boolean> = {};
    const t: Record<string, string> = {};
    for (const q of questions) {
      const answer = storedAnswers[q.question];
      if (answer === undefined) continue;
      const parsed = parseStoredAnswer(answer, q.options, q.multiSelect);
      p[q.question] = parsed.picked;
      if (parsed.other !== null) {
        o[q.question] = true;
        t[q.question] = parsed.other;
      }
    }
    return { picked: p, otherOn: o, otherText: t };
  }, [storedAnswers, questions]);

  function answerFor(question: string): string {
    const labels = picked[question] ?? [];
    const free = otherOn[question] ? (otherText[question] ?? '').trim() : '';
    const multi = questions.find((q) => q.question === question)?.multiSelect === true;
    if (otherOn[question] && free.length === 0 && !multi) return OTHER;
    return joinAnswer(free.length > 0 ? [...labels, free] : labels);
  }

  const complete = questions.every((q) => answerFor(q.question).length > 0);

  function toggle(question: string, label: string, multiSelect: boolean): void {
    setPicked((prev) => {
      const current = prev[question] ?? [];
      if (!multiSelect) {
        return { ...prev, [question]: current.includes(label) ? [] : [label] };
      }
      return {
        ...prev,
        [question]: current.includes(label)
          ? current.filter((l) => l !== label)
          : [...current, label],
      };
    });
    // A single-select question has exactly one answer: picking an option puts Other away.
    if (!multiSelect) setOtherOn((prev) => ({ ...prev, [question]: false }));
  }

  function toggleOther(question: string, multiSelect: boolean): void {
    setOtherOn((prev) => {
      const next = prev[question] !== true;
      if (next && !multiSelect) setPicked((p) => ({ ...p, [question]: [] }));
      return { ...prev, [question]: next };
    });
  }

  function submit(): void {
    if (!requestId || !complete) return;
    const answers: Record<string, string> = {};
    for (const q of questions) answers[q.question] = answerFor(q.question);
    onAnswer(requestId, answers);
  }

  return (
    <View testID="question-card" style={{ marginBottom: space.sm, position: 'relative' }}>
      {entry.permissionExpiry && !resolved ? (
        <QuestionCountdown expiry={entry.permissionExpiry} />
      ) : null}
      {questions.map((q) => {
        const selected = resolved
          ? (resolvedDisplay?.picked[q.question] ?? [])
          : (picked[q.question] ?? []);
        const otherActive = resolved
          ? resolvedDisplay?.otherOn[q.question] === true
          : otherOn[q.question] === true;
        const resolvedOtherText = resolved ? resolvedDisplay?.otherText[q.question] : undefined;
        const kind = q.multiSelect ? 'checkbox' : 'radio';
        return (
          <View testID="question-block" key={q.question} style={{ marginBottom: space.md }}>
            <SectionHeader title={q.header} />
            <Text
              style={{
                ...typography.body,
                color: resolved ? colors.ink2 : colors.ink,
                marginHorizontal: space.xs,
                marginBottom: space.sm,
              }}
            >
              {q.question}
            </Text>
            <Group>
              {q.options.map((o) => {
                const on = selected.includes(o.label);
                return (
                  <Row
                    key={o.label}
                    testID="question-option"
                    role={kind}
                    accessibilityState={{ checked: on, disabled: resolved !== undefined }}
                    title={o.label}
                    subtitle={o.description}
                    leading={<OptionIndicator multiSelect={q.multiSelect} on={on} />}
                    onPress={
                      resolved !== undefined
                        ? undefined
                        : () => toggle(q.question, o.label, q.multiSelect)
                    }
                  />
                );
              })}
              <Row
                testID="question-other"
                role={kind}
                accessibilityState={{ checked: otherActive, disabled: resolved !== undefined }}
                title={OTHER}
                leading={<OptionIndicator multiSelect={q.multiSelect} on={otherActive} />}
                onPress={
                  resolved !== undefined ? undefined : () => toggleOther(q.question, q.multiSelect)
                }
              />
            </Group>
            {otherActive && !resolved ? (
              <TextInput
                testID="question-other-input"
                accessibilityLabel={`Other answer for ${q.question}`}
                multiline
                autoFocus
                onFocus={() => onInputFocusChange?.(true)}
                onBlur={() => onInputFocusChange?.(false)}
                value={otherText[q.question] ?? ''}
                onChangeText={(text) => setOtherText((prev) => ({ ...prev, [q.question]: text }))}
                style={{ ...answerField(colors), minHeight: 40 }}
              />
            ) : null}
            {resolved && otherActive ? (
              <Text
                testID="question-other-answer"
                style={{ ...answerField(colors), color: colors.ink2 }}
              >
                {resolvedOtherText}
              </Text>
            ) : null}
          </View>
        );
      })}
      <QuestionFooter
        entry={entry}
        onCancel={onCancel}
        submit={{ disabled: !complete, onPress: submit }}
      />
    </View>
  );
}

function answerField(colors: ReturnType<typeof useTheme>) {
  return {
    ...typography.body,
    color: colors.ink,
    backgroundColor: colors.paperRaised,
    borderRadius: radii.md,
    padding: space.sm,
    marginTop: space.sm,
  } as const;
}

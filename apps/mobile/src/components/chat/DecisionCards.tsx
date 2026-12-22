// The chat's open decision cards (spec/09 § `patch_decide`, spec/15 § Decision cards), above the
// composer under the Needs you card: one at a time, with arrows between them. Read straight off
// the chat's row, so a card goes the moment it is settled anywhere.

import React from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { create } from 'zustand';
import { useRouter, type Href } from 'expo-router';
import { padRoute } from '../../lib/pads';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Pencil, X } from 'lucide-react-native';
import {
  decisionAnswerProblem,
  decisionLabels,
  DECISION_NOTHING_TO_ADD,
  offerAccepted,
  type DecisionAction,
  type DecisionView,
} from '@patch/wire';
import { api } from '../../api/rest';
import { ensurePermission } from '../../lib/permissionGate';
import { apiUrl } from '../../config';
import { useChatStore } from '@patch/client';
import { useAnchor } from '../../lib/popoverPlace';
import { AnchoredMenu } from '../AnchoredMenu';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';
import { ChatMarkdown } from '../ChatMarkdown';
import { ServedImage } from './timeline/FileCards';
import { ZoomableImageViewer } from './timeline/ZoomableImageViewer';
import { TodoItems } from './TodoItems';

/** What the user has typed on a card and not yet sent, kept per chat+card so a re-render or a step to another card loses none. */
interface Pending {
  note: string;
  text: string;
  /** The draft as edited; undefined until the pencil is used. */
  draft?: string;
  editing: boolean;
  picks: string[];
}
const EMPTY: Pending = { note: '', text: '', editing: false, picks: [] };

interface PendingStore {
  byKey: Record<string, Pending>;
  patch(key: string, p: Partial<Pending>): void;
  clear(key: string): void;
}
export const useDecisionPending = create<PendingStore>((set) => ({
  byKey: {},
  patch: (key, p) =>
    set((s) => ({ byKey: { ...s.byKey, [key]: { ...(s.byKey[key] ?? EMPTY), ...p } } })),
  clear: (key) =>
    set((s) => {
      const { [key]: _gone, ...rest } = s.byKey;
      return { byKey: rest };
    }),
}));

const NO_DECISIONS: DecisionView[] = [];

/** `chatName` names the chat on the card, for a list of cards from many chats (the Inbox). */
export function DecisionCards({
  chatId,
  chatName,
}: {
  chatId: string;
  chatName?: string;
}): React.ReactElement | null {
  const cards = useChatStore((s) => s.chats[chatId]?.decisions) ?? NO_DECISIONS;
  const [index, setIndex] = React.useState(0);
  if (cards.length === 0) return null;
  const at = Math.min(index, cards.length - 1);
  return (
    <DecisionCard
      key={`${chatId}:${cards[at]!.id}`}
      chatId={chatId}
      {...(chatName !== undefined ? { chatName } : {})}
      card={cards[at]!}
      deck={cards}
      index={at}
      onGo={setIndex}
    />
  );
}

/** What tapping a ref does, or null when the phone cannot open it. */
export function refOpener(
  chatId: string,
  r: NonNullable<DecisionView['refs']>[number],
  push: (href: Href) => void,
): (() => void) | null {
  if (r.url !== undefined) {
    const url = r.url;
    return /^https?:\/\//i.test(url) ? () => void Linking.openURL(url) : null;
  }
  if (r.pad !== undefined) {
    const href = padRoute(r.pad) as Href;
    return () => push(href);
  }
  return null;
}

/** A ref chip; a Pad ref shows its thumbnail with the name under it once that loads. */
function DecisionRef({
  r,
  open,
}: {
  r: NonNullable<DecisionView['refs']>[number];
  open: (() => void) | null;
}): React.ReactElement {
  const colors = useTheme();
  const padId = r.pad;
  const [pad, setPad] = React.useState<{ name: string; thumbUrl: string } | null>(null);
  const [padFailed, setPadFailed] = React.useState(false);
  React.useEffect(() => {
    if (padId === undefined) return;
    let live = true;
    api
      .getPad(padId)
      .then((v) => {
        if (live && v.thumbUrl !== null) setPad({ name: v.name, thumbUrl: v.thumbUrl });
      })
      .catch((e: unknown) => {
        console.error(`Decision card: could not load Pad ${padId}`, e);
        if (live) setPadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [padId]);
  if (pad !== null) {
    return (
      <Pressable
        testID="decision-ref-pad"
        accessibilityRole="link"
        accessibilityLabel={`Open Pad ${pad.name}`}
        onPress={open ?? undefined}
        disabled={!open}
        style={{ width: 160, gap: space.xs }}
      >
        <ServedImage
          url={apiUrl(pad.thumbUrl)}
          style={{
            width: 160,
            height: 110,
            borderRadius: radii.sm,
            borderWidth: 1,
            borderColor: colors.divider,
          }}
          resizeMode="cover"
          accessibilityLabel={pad.name}
        />
        <Text numberOfLines={1} style={{ color: colors.ink2, fontSize: textMin }}>
          {pad.name}
        </Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      testID="decision-ref"
      accessibilityRole={open ? 'link' : 'text'}
      disabled={!open}
      onPress={open ?? undefined}
      style={{
        minHeight: 36,
        justifyContent: 'center',
        paddingHorizontal: space.md,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.pill,
      }}
    >
      <Text style={{ color: colors.ink2, fontSize: textMin }}>
        {r.label}
        {padFailed ? (
          <Text testID="decision-pad-error" style={{ color: colors.red }}>
            {'  Preview failed'}
          </Text>
        ) : null}
      </Text>
    </Pressable>
  );
}

function DecisionCard({
  chatId,
  chatName,
  card,
  deck,
  index,
  onGo,
}: {
  chatId: string;
  chatName?: string;
  card: DecisionView;
  deck: DecisionView[];
  index: number;
  onGo: (index: number) => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const { height } = useWindowDimensions();
  const key = `${chatId}:${card.id}`;
  const pending = useDecisionPending((s) => s.byKey[key]) ?? EMPTY;
  const patch = useDecisionPending((s) => s.patch);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [ticking, setTicking] = React.useState<ReadonlySet<string>>(new Set());
  const [viewer, setViewer] = React.useState<{ url: string; name: string } | null>(null);
  const jump = useAnchor();

  const isAnswer = card.kind === 'answer';
  const draftText = pending.draft ?? card.draft?.text;
  const supported =
    card.kind === 'yesno' ||
    card.kind === 'choice' ||
    card.kind === 'text' ||
    card.kind === 'todo' ||
    isAnswer;

  const tick = async (item: string): Promise<void> => {
    setError(null);
    setTicking((t) => new Set(t).add(item));
    try {
      await api.settleDecision(chatId, card.id, { action: 'tick', item });
    } catch (e) {
      setTicking((t) => new Set([...t].filter((id) => id !== item)));
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const submit = async (action: DecisionAction): Promise<void> => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      // Turning agent calls on from an offer asks to ring full screen first, and
      // leaves the card unanswered if that is refused (spec/09 § Offering a feature).
      if (
        card.offer === 'agentCalls' &&
        offerAccepted(card, action) &&
        !(await ensurePermission('fullScreen'))
      ) {
        setError('Patch can’t ring this phone full screen, so agent calls stay off');
        return;
      }
      await api.settleDecision(chatId, card.id, action);
      useDecisionPending.getState().clear(key);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const answer = (extra: Pick<DecisionAction, 'picks' | 'text'>): void => {
    const action: DecisionAction = { action: 'answer', ...extra };
    const note = pending.note.trim();
    if (note !== '' && card.kind !== 'text') action.note = note;
    if (
      pending.draft !== undefined &&
      card.draft !== undefined &&
      pending.draft !== card.draft.text
    ) {
      if (pending.draft.trim() === '') {
        setError('The draft is empty');
        return;
      }
      action.draft = pending.draft;
    }
    const problem = decisionAnswerProblem(card, action);
    if (problem !== null) {
      setError(problem);
      return;
    }
    void submit(action);
  };

  const canSend =
    !busy &&
    decisionAnswerProblem(card, {
      action: 'answer',
      picks: pending.picks,
      text: pending.text,
    }) === null;

  const multi = card.kind === 'choice' && card.multi === true;
  const hasNote = pending.note.trim() !== '';
  // Multi-choice sends the picks with the note, or the note alone when nothing is ticked.
  const canSendNote = !busy && (multi ? pending.picks.length > 0 || hasNote : hasNote);

  const pill = {
    minHeight: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.divider,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    paddingHorizontal: space.lg,
    flexDirection: 'row' as const,
    gap: space.xs,
  };
  const pillText = { color: colors.ink, fontSize: 16, fontFamily: fonts.bodyMedium };
  const primary = { ...pill, backgroundColor: colors.leaf, borderColor: colors.leaf };
  const primaryText = { ...pillText, color: colors.onAccent };
  const field = {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: 22,
    paddingHorizontal: space.md + 2,
    paddingVertical: space.sm + 3,
    fontSize: 15,
    fontFamily: fonts.body,
    color: colors.ink,
    backgroundColor: colors.paper,
  };

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg }}>
      <Text style={{ ...typography.label, color: colors.permission }}>Needs you</Text>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <Pressable
          ref={jump.ref}
          testID="decision-position"
          accessibilityRole="button"
          accessibilityLabel={`Card ${index + 1} of ${deck.length}, go to another`}
          disabled={deck.length === 1}
          onPress={jump.open}
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            paddingHorizontal: space.sm,
          }}
        >
          <Text style={{ color: colors.ink3, fontSize: textMin }}>
            {`${index + 1} of ${deck.length}`}
          </Text>
          {deck.length > 1 ? <ChevronDown size={14} color={colors.ink3} /> : null}
        </Pressable>
      </View>
      {jump.anchor !== null ? (
        <AnchoredMenu
          visible
          anchorTo={jump.anchor}
          onDismiss={jump.close}
          onSelect={(id) => onGo(deck.findIndex((c) => c.id === id))}
          items={deck.map((c, i) => ({
            id: c.id,
            label: `${i + 1}. ${c.title}`,
            selected: i === index,
            testID: 'decision-jump-option',
          }))}
        />
      ) : null}
      <Pressable
        testID="decision-prev"
        accessibilityRole="button"
        accessibilityLabel="Previous card"
        disabled={index === 0}
        onPress={() => onGo(index - 1)}
        style={{
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: index === 0 ? 0.35 : 1,
        }}
      >
        <ChevronLeft size={20} color={colors.ink2} />
      </Pressable>
      <Pressable
        testID="decision-next"
        accessibilityRole="button"
        accessibilityLabel="Next card"
        disabled={index === deck.length - 1}
        onPress={() => onGo(index + 1)}
        style={{
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: index === deck.length - 1 ? 0.35 : 1,
        }}
      >
        <ChevronRight size={20} color={colors.ink2} />
      </Pressable>
      <Pressable
        testID="decision-dismiss"
        accessibilityRole="button"
        accessibilityLabel="Dismiss"
        accessibilityHint="Agent receives no response"
        disabled={busy}
        onPress={() => void submit({ action: 'dismiss' })}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <X size={20} color={colors.ink2} />
      </Pressable>
    </View>
  );

  return (
    <View
      testID="decision-card"
      style={{
        marginHorizontal: space.md,
        marginBottom: space.sm,
        borderRadius: radii.lg + 2,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        maxHeight: Math.round(height * 0.6),
        overflow: 'hidden',
      }}
    >
      {header}
      <ScrollView
        style={{ flexShrink: 1 }}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.xs, gap: space.md }}
        keyboardShouldPersistTaps="handled"
      >
        {chatName !== undefined ? (
          <Text
            testID="decision-chat"
            style={{ color: colors.ink3, fontSize: textMin, marginBottom: -space.sm }}
          >
            {chatName}
          </Text>
        ) : null}
        <Text
          testID="decision-title"
          style={{ ...typography.rowTitle, fontSize: 17, lineHeight: 23, color: colors.ink }}
        >
          {card.title}
        </Text>
        {card.context ? (
          <View testID="decision-context">
            <ChatMarkdown content={card.context} color={colors.ink2} selectable={false} />
          </View>
        ) : null}
        {card.images && card.images.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {card.images.map((img, i) => (
              <Pressable
                key={`${i}-${img.url}`}
                testID="decision-image"
                accessibilityRole="imagebutton"
                accessibilityLabel={`View ${img.name}`}
                onPress={() => setViewer({ url: apiUrl(img.url), name: img.name })}
              >
                <ServedImage
                  url={apiUrl(img.url)}
                  style={{ width: 140, height: 140, borderRadius: radii.sm }}
                  resizeMode="cover"
                  accessibilityLabel={img.name}
                />
              </Pressable>
            ))}
          </View>
        ) : null}
        {card.items ? <TodoItems items={card.items} ticking={ticking} onTick={tick} /> : null}
        {card.refs && card.refs.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {card.refs.map((r, i) => (
              <DecisionRef
                key={`${i}-${r.label}`}
                r={r}
                open={refOpener(chatId, r, (href) => router.push(href))}
              />
            ))}
          </View>
        ) : null}
        {card.draft ? (
          <View
            testID="decision-draft"
            style={{
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.radius + 2,
              backgroundColor: colors.paper,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingLeft: space.md,
                gap: space.sm,
              }}
            >
              <Text style={{ flex: 1, color: colors.ink3, fontSize: textMin }}>
                {card.draft.label}
                {pending.draft !== undefined && pending.draft !== card.draft.text
                  ? ' · Edited'
                  : ''}
              </Text>
              <Pressable
                testID="decision-draft-edit"
                accessibilityRole="button"
                accessibilityLabel="Edit the draft"
                onPress={() => patch(key, { editing: !pending.editing, draft: draftText })}
                style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Pencil size={18} color={colors.ink2} />
              </Pressable>
            </View>
            {pending.editing ? (
              <TextInput
                testID="decision-draft-input"
                multiline
                value={draftText ?? ''}
                onChangeText={(t) => patch(key, { draft: t })}
                style={{
                  paddingHorizontal: space.md,
                  paddingBottom: space.md,
                  fontSize: 15,
                  lineHeight: 22,
                  color: colors.ink,
                  fontFamily: fonts.body,
                  textAlignVertical: 'top',
                }}
              />
            ) : (
              <Text
                testID="decision-draft-text"
                style={{
                  paddingHorizontal: space.md,
                  paddingBottom: space.md,
                  fontSize: 15,
                  lineHeight: 22,
                  color: colors.ink,
                }}
              >
                {draftText}
              </Text>
            )}
          </View>
        ) : null}
      </ScrollView>
      <View
        style={{
          gap: space.sm,
          padding: space.md,
          marginTop: space.sm,
          borderTopWidth: 1,
          borderTopColor: colors.lineSoft,
        }}
      >
        {error !== null ? (
          <Text
            testID="decision-error"
            accessibilityRole="alert"
            style={{ color: colors.red, fontSize: textMin }}
          >
            {error}
          </Text>
        ) : null}
        {!supported ? (
          <Text testID="decision-unsupported" style={{ color: colors.ink3, fontSize: textMin }}>
            This card needs a newer app. You can dismiss it.
          </Text>
        ) : null}
        {supported && card.kind === 'text' ? (
          <TextInput
            testID="decision-text"
            multiline
            placeholder="Your answer"
            placeholderTextColor={colors.ink3}
            value={pending.text}
            onChangeText={(t) => patch(key, { text: t })}
            style={field}
          />
        ) : null}
        {card.kind === 'choice' ? (
          <View style={{ gap: space.sm }}>
            {(card.options ?? []).map((opt) => {
              const on = pending.picks.includes(opt);
              return (
                <Pressable
                  key={opt}
                  testID="decision-option"
                  accessibilityRole={card.multi ? 'checkbox' : 'button'}
                  accessibilityState={card.multi ? { checked: on } : {}}
                  disabled={busy}
                  onPress={() =>
                    card.multi
                      ? patch(key, {
                          picks: on
                            ? pending.picks.filter((p) => p !== opt)
                            : [...pending.picks, opt],
                        })
                      : answer({ picks: [opt] })
                  }
                  style={{
                    ...pill,
                    justifyContent: 'flex-start',
                    borderColor: on ? colors.leaf : colors.divider,
                  }}
                >
                  {card.multi ? (
                    <View
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 5,
                        borderWidth: 1.5,
                        borderColor: on ? colors.leaf : colors.ink3,
                        backgroundColor: on ? colors.leaf : 'transparent',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {on ? <Check size={14} color={colors.onAccent} /> : null}
                    </View>
                  ) : null}
                  <Text style={{ ...pillText, flexShrink: 1 }}>{opt}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {supported && card.kind !== 'text' ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.sm }}>
            <TextInput
              testID="decision-note"
              multiline
              placeholder={isAnswer ? 'Reply (optional)' : 'Add a note'}
              placeholderTextColor={colors.ink3}
              value={pending.note}
              onChangeText={(t) => patch(key, { note: t })}
              style={{ ...field, flex: 1 }}
            />
            {!isAnswer ? (
              <Pressable
                testID="decision-send-note"
                accessibilityRole="button"
                accessibilityState={{ disabled: !canSendNote }}
                disabled={!canSendNote}
                onPress={() => answer(multi ? { picks: pending.picks } : {})}
                style={{
                  ...(multi ? primary : pill),
                  minHeight: 44,
                  opacity: canSendNote ? 1 : 0.4,
                }}
              >
                <Text style={multi ? primaryText : pillText}>{multi ? 'Send' : 'Send note'}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {card.kind === 'yesno' ? (
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {decisionLabels(card).map((label, i) => (
              <Pressable
                key={label}
                testID={i === 0 ? 'decision-yes' : 'decision-no'}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => answer({ picks: [label] })}
                style={{ ...(i === 0 ? primary : pill), flex: 1 }}
              >
                <Text style={i === 0 ? primaryText : pillText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {card.kind === 'text' ? (
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <Pressable
              testID="decision-send"
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={() => answer({ text: pending.text.trim() })}
              style={{ ...primary, flex: 1, opacity: canSend ? 1 : 0.4 }}
            >
              <Text style={primaryText}>Send</Text>
            </Pressable>
            <Pressable
              testID="decision-nothing"
              accessibilityRole="button"
              disabled={busy}
              onPress={() => answer({ text: DECISION_NOTHING_TO_ADD })}
              style={{ ...pill, flex: 1 }}
            >
              <Text style={pillText}>Nothing to add</Text>
            </Pressable>
          </View>
        ) : null}
        {isAnswer ? (
          <Pressable
            testID="decision-got-it"
            accessibilityRole="button"
            disabled={busy}
            onPress={() => answer({})}
            style={primary}
          >
            <Text style={primaryText}>Got it</Text>
          </Pressable>
        ) : null}
      </View>
      {viewer ? (
        <ZoomableImageViewer url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />
      ) : null}
    </View>
  );
}

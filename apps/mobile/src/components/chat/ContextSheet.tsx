// "What the agent received": everything a chat's agent was handed, by where it came from, with how
// much Patch knows about each piece. A bottom sheet opened from the chat's ⋯ menu and from a goal
// row's ruling, over whatever is open (mounted once in the root layout).
//
// Patch's own prompts link to their entry in Settings → Prompts. A user's file shows its path and
// its text, fetched from the chat's host through the server on request (a host that is offline says
// so). What Patch cannot see is marked not visible, and a capture that failed says why: nothing is
// shown as empty and fine. It pads past the system navigation bar once (`insets.bottom`).

import type { ChatContextAnswer } from '@patch/client';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  PROMPT_CATALOGUE,
  type ContextItem,
  gradeChip,
  groupContext,
  ownerLabel,
  sizeLabel,
} from '@patch/wire';
import { api } from '../../api/rest';
import { space, typography, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { BottomSheet } from '../BottomSheet';
import { promptHref } from '../settings/PromptLink';
import { problemText } from '../settings/sharedWrite';
import { Chips, ErrorLine, GroupLabel, Muted, SettingsButton } from '../settings/ui';
import { StateChip, type StateTone } from '../ui/StateChip';

type Ruling = ChatContextAnswer['judgeRulings'][number];

const TONE: Record<'ok' | 'wait' | 'bad', StateTone> = { ok: 'ok', wait: 'quiet', bad: 'bad' };

/** An async read that settles on its value or on the failure, never on a stand-in. */
function useLoaded<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
): { data?: T; error?: unknown } {
  const [state, setState] = React.useState<{ data?: T; error?: unknown }>({});
  React.useEffect(() => {
    let live = true;
    setState({});
    load().then(
      (data) => live && setState({ data }),
      (error: unknown) => live && setState({ error }),
    );
    return () => {
      live = false;
    };
    // `deps` stands for what `load` closes over.
  }, deps);
  return state;
}

function SheetTitle(): React.ReactElement {
  const colors = useTheme();
  return (
    <Text accessibilityRole="header" style={{ ...typography.sectionHeader, color: colors.ink }}>
      What the agent received
    </Text>
  );
}

export function ContextSheet(): React.ReactElement | null {
  const target = useUiStore((s) => s.contextSheet);
  const close = useUiStore((s) => s.openContextSheet);
  if (target === null) return null;
  return (
    <BottomSheet testID="context-sheet" onClose={() => close(null)}>
      <SheetTitle />
      <ContextBody chatId={target.chatId} openedAt={target.seq} onClose={() => close(null)} />
    </BottomSheet>
  );
}

function ContextBody({
  chatId,
  openedAt,
  onClose,
}: {
  chatId: string;
  openedAt: number | undefined;
  onClose: () => void;
}): React.ReactElement {
  // Now, or the capture in force at a record position (a goal row's ruling).
  const [atSeq, setAtSeq] = React.useState<number | undefined>(openedAt);
  React.useEffect(() => setAtSeq(openedAt), [openedAt]);
  const { data, error } = useLoaded(() => api.chatContext(chatId, atSeq), [chatId, atSeq]);

  if (error !== undefined) {
    return (
      <ErrorLine
        testID="context-error"
        message={`Context details unavailable: ${problemText(error)}`}
      />
    );
  }
  if (data === undefined) return <Muted testID="context-loading">Loading</Muted>;
  const { context, captures, judgeRulings } = data;
  const sections = context ? groupContext(context.manifest) : [];
  // The ruling a goal row opened this at: the latest one at or before it.
  const focused =
    openedAt === undefined ? undefined : judgeRulings.filter((r) => r.seq <= openedAt).at(-1);
  // Newest first, except that the ruling a goal row opened this at leads.
  const latest = [...judgeRulings].reverse().slice(0, 10);
  const rulings =
    focused === undefined
      ? latest
      : [focused, ...latest.filter((r) => r.rulingId !== focused.rulingId)];
  const choices = ['now', ...captures.map((c) => String(c.seq))];
  // Opened from a goal row, the judge's rulings come first: that is what was asked for.
  const judgeFirst = focused !== undefined;
  const judgeGroup =
    rulings.length > 0 ? (
      <View testID="context-group-judge" style={{ gap: space.xs }}>
        <GroupLabel>Goal judge</GroupLabel>
        {rulings.map((r) => (
          <RulingRow
            key={r.rulingId}
            chatId={chatId}
            ruling={r}
            open={focused?.rulingId === r.rulingId}
            onOpenPrompt={onClose}
          />
        ))}
      </View>
    ) : null;

  return (
    <View testID="context-body" style={{ gap: space.md }}>
      {captures.length > 1 || atSeq !== undefined ? (
        <Chips<string>
          options={choices}
          selected={atSeq === undefined ? 'now' : String(atSeq)}
          onSelect={(v) => setAtSeq(v === 'now' ? undefined : Number(v))}
          testIDPrefix="context-capture"
          labelPrefix="Capture"
          labelOf={(v) => (v === 'now' ? 'Now' : `At ${v}`)}
        />
      ) : null}
      {context === null ? (
        <Muted testID="context-none">Nothing captured for this chat yet</Muted>
      ) : context.manifest.error !== undefined ? (
        <ErrorLine
          testID="context-unavailable"
          message={`Context details unavailable: ${context.manifest.error}`}
        />
      ) : null}
      {judgeFirst ? judgeGroup : null}
      {sections.map(({ group, items }) => (
        <View key={group} testID={`context-group-${group}`} style={{ gap: space.xs }}>
          <GroupLabel>{group}</GroupLabel>
          {items.map((item) => (
            <ItemRow key={item.id} chatId={chatId} item={item} onOpenPrompt={onClose} />
          ))}
        </View>
      ))}
      {judgeFirst ? null : judgeGroup}
    </View>
  );
}

/** One thing the agent was handed: what it is, who owns it, how well Patch knows it, and where to read it. */
function ItemRow({
  chatId,
  item,
  onOpenPrompt,
}: {
  chatId: string;
  item: ContextItem;
  onOpenPrompt: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const chip = gradeChip(item);
  const inCatalogue = item.promptId !== undefined && PROMPT_CATALOGUE.has(item.promptId);
  // An unedited Patch prompt has no stored text: it is the catalogue's own.
  const catalogueText =
    inCatalogue && item.hash === undefined ? PROMPT_CATALOGUE.get(item.promptId!).default : null;
  return (
    <View testID={`context-item-${item.id}`} style={{ paddingVertical: space.xs, gap: 2 }}>
      <Pressable
        testID={`context-item-${item.id}-toggle`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
      >
        <Text style={{ ...typography.rowTitle, color: colors.ink, flex: 1 }}>{item.label}</Text>
        <StateChip tone="quiet" testID={`context-item-${item.id}-owner`}>
          {ownerLabel(item.owner)}
        </StateChip>
        <StateChip tone={TONE[chip.tone]} testID={`context-item-${item.id}-grade`}>
          {chip.label}
        </StateChip>
      </Pressable>
      {item.error !== undefined ? (
        <Text
          testID={`context-item-${item.id}-error`}
          style={{ ...typography.meta, color: colors.red }}
        >
          Unavailable: {item.error}
        </Text>
      ) : null}
      {item.kind === 'not_sent' && item.reason !== undefined ? (
        <Muted testID={`context-item-${item.id}-reason`}>{item.reason}</Muted>
      ) : null}
      {item.source !== '' ? (
        <Text style={{ ...typography.code, color: colors.ink3 }}>{item.source}</Text>
      ) : null}
      {item.bytes !== undefined ? <Muted>{sizeLabel(item.bytes)}</Muted> : null}
      {inCatalogue ? (
        <SettingsButton
          testID={`context-item-${item.id}-prompt`}
          label="Open in Prompts"
          variant="quiet"
          onPress={() => {
            onOpenPrompt();
            router.push(promptHref(item.promptId!));
          }}
        />
      ) : null}
      {open && catalogueText !== null ? (
        <Mono testID={`context-item-${item.id}-text`}>{catalogueText}</Mono>
      ) : null}
      {open && item.hash !== undefined ? (
        <BlobText chatId={chatId} hash={item.hash} testID={`context-item-${item.id}-text`} />
      ) : null}
      {open && catalogueText === null && item.hash === undefined ? (
        <Muted testID={`context-item-${item.id}-no-text`}>
          {item.kind === 'not_sent'
            ? 'Not sent to this provider'
            : item.grade === 'not_visible'
              ? 'The text is not available to Patch'
              : 'Patch holds no text for this item'}
        </Muted>
      ) : null}
    </View>
  );
}

function Mono({ children, testID }: { children: string; testID: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      selectable
      testID={testID}
      style={{
        ...typography.code,
        color: colors.ink2,
        backgroundColor: colors.bgSoft,
        padding: space.sm,
        borderRadius: 6,
      }}
    >
      {children}
    </Text>
  );
}

/** The text behind a hash, asked of the chat's host through the server; a refusal is shown as the server said it. */
function BlobText({
  chatId,
  hash,
  testID,
}: {
  chatId: string;
  hash: string;
  testID: string;
}): React.ReactElement {
  const { data, error } = useLoaded(() => api.chatContextText(chatId, hash), [chatId, hash]);
  if (error !== undefined)
    return <ErrorLine testID={`${testID}-error`} message={problemText(error)} />;
  if (data === undefined) return <Muted>Loading</Muted>;
  return <Mono testID={testID}>{data}</Mono>;
}

/** One ruling of the goal judge: what it was asked, by reference. */
function RulingRow({
  chatId,
  ruling,
  open: openedHere,
  onOpenPrompt,
}: {
  chatId: string;
  ruling: Ruling;
  open: boolean;
  onOpenPrompt: () => void;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const [open, setOpen] = React.useState(openedHere);
  React.useEffect(() => {
    if (openedHere) setOpen(true);
  }, [openedHere]);
  const id = ruling.rulingId;
  return (
    <View testID={`context-ruling-${id}`} style={{ paddingVertical: space.xs, gap: 2 }}>
      <Pressable
        testID={`context-ruling-${id}-toggle`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}
      >
        <Text style={{ ...typography.rowTitle, color: colors.ink, flex: 1 }}>
          {new Date(ruling.at).toLocaleString()}
        </Text>
        <StateChip tone="quiet">{String(ruling.strictness)}</StateChip>
        <StateChip
          tone={ruling.error === undefined ? 'ok' : 'bad'}
          testID={`context-ruling-${id}-grade`}
        >
          {ruling.error === undefined ? 'Exact' : 'Unavailable'}
        </StateChip>
      </Pressable>
      <Text style={{ ...typography.code, color: colors.ink3 }}>
        {ruling.model} · {ruling.tools.join(', ')}
      </Text>
      {ruling.error !== undefined ? (
        <Text
          testID={`context-ruling-${id}-error`}
          style={{ ...typography.meta, color: colors.red }}
        >
          Unavailable: {ruling.error}
        </Text>
      ) : null}
      <SettingsButton
        testID={`context-ruling-${id}-prompt`}
        label="Judge instructions"
        variant="quiet"
        onPress={() => {
          onOpenPrompt();
          router.push(promptHref('goal.judge.core'));
        }}
      />
      {open && ruling.promptHash !== undefined ? (
        <BlobText chatId={chatId} hash={ruling.promptHash} testID={`context-ruling-${id}-text`} />
      ) : null}
      {open && ruling.history !== null ? (
        <Muted testID={`context-ruling-${id}-history`}>
          The chat record through message {ruling.history.throughSeq}
        </Muted>
      ) : null}
    </View>
  );
}

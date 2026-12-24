// "What the agent received": everything a chat's agent was handed, by where it came from, with how
// much Patch knows about each piece. A bottom sheet opened from the chat's ⋯ menu over
// whatever is open (mounted once in the root layout).
//
// Patch's own prompts link to their entry in Settings → Prompts. A user's file shows its path and
// its text, fetched from the chat's host through the server on request (a host that is offline says
// so). What Patch cannot see is marked not visible, and a capture that failed says why: nothing is
// shown as empty and fine. It pads past the system navigation bar once (`insets.bottom`).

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
import { Sheet } from '../ui/Sheet';
import { SheetHeader } from '../ui/SheetHeader';
import { promptHref } from '../settings/rows/PromptRow';
import { problemText, reworded, useScreenLoad } from '@patch/client';
import { Chips, ErrorLine, GroupLabel, LoadLine, Muted, SettingsButton } from '../settings/ui';
import { StateChip, type StateTone } from '../ui/StateChip';

/** A read whose refusal is said in the server's words. */
const said = <T,>(read: Promise<T>): Promise<T> =>
  read.catch((e: unknown) => {
    throw reworded(e, problemText(e));
  });

const TONE: Record<'ok' | 'wait' | 'bad', StateTone> = { ok: 'ok', wait: 'quiet', bad: 'bad' };

export function ContextSheet(): React.ReactElement | null {
  const target = useUiStore((s) => s.contextSheet);
  const close = useUiStore((s) => s.openContextSheet);
  if (target === null) return null;
  return (
    <Sheet testID="context-sheet" onClose={() => close(null)}>
      <SheetHeader title="What the agent received" />
      <ContextBody chatId={target.chatId} openedAt={target.seq} onClose={() => close(null)} />
    </Sheet>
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
  // Now, or the capture in force at a record position.
  const [atSeq, setAtSeq] = React.useState<number | undefined>(openedAt);
  React.useEffect(() => setAtSeq(openedAt), [openedAt]);
  const read = useScreenLoad(`context:${chatId}:${atSeq}`, () =>
    said(api.chatContext(chatId, atSeq)),
  );
  const data = read.value;
  if (data === undefined) {
    return (
      <LoadLine
        view={read.view}
        testID={read.view === 'failed' ? 'context-error' : 'context-loading'}
        failed={`Context details unavailable: ${read.error}`}
        onRetry={() => void read.retry()}
      />
    );
  }
  const { context, captures } = data;
  const sections = context ? groupContext(context.manifest) : [];
  const choices = ['now', ...captures.map((c) => String(c.seq))];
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
      {sections.map(({ group, items }) => (
        <View key={group} testID={`context-group-${group}`} style={{ gap: space.xs }}>
          <GroupLabel>{group}</GroupLabel>
          {items.map((item) => (
            <ItemRow key={item.id} chatId={chatId} item={item} onOpenPrompt={onClose} />
          ))}
        </View>
      ))}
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
  const read = useScreenLoad(`context-text:${chatId}:${hash}`, () =>
    said(api.chatContextText(chatId, hash)),
  );
  if (read.value === undefined) {
    return (
      <LoadLine
        view={read.view}
        testID={read.view === 'failed' ? `${testID}-error` : undefined}
        failed={`${read.error}`}
        onRetry={() => void read.retry()}
      />
    );
  }
  return <Mono testID={testID}>{read.value}</Mono>;
}

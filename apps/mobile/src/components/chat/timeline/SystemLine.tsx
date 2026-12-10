import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { type Href, useRouter } from 'expo-router';
import {
  ArrowLeftRight,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleX,
  Clock,
  CornerDownLeft,
  Eye,
  Flag,
  Info,
  LayoutPanelTop,
  Link2,
  ListChecks,
  Minimize2,
  Phone,
  Shield,
  SquareTerminal,
  StickyNote,
  Target,
  Unplug,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import { errorCopy } from '@patch/wire';
import {
  describeLine,
  type DescribableLine,
  type LineBody,
  type LineFormat,
  type LineIcon,
} from '@patch/wire/rows';
import { draftLinkedChat, linkedChatError } from '../../../lib/linkedChat';
import { permissionModeShortLabel } from '../../../lib/permissionModes';
import { space, typography, useTheme } from '../../../lib/theme';
import { formatReset } from '../../../lib/usage';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { useUiStore } from '../../../stores/uiStore';
import { ChatMarkdown } from '../../ChatMarkdown';
import { clock } from '../status/useAwareItems';
import { CallReplyCard } from './AgentCards';

const ICONS: Record<LineIcon, LucideIcon> = {
  compact: Minimize2,
  shield: Shield,
  swap: ArrowLeftRight,
  link: Link2,
  unplug: Unplug,
  target: Target,
  zap: Zap,
  clock: Clock,
  eye: Eye,
  list: ListChecks,
  check: CircleCheck,
  x: CircleX,
  pad: LayoutPanelTop,
  flag: Flag,
  bot: Bot,
  terminal: SquareTerminal,
  return: CornerDownLeft,
  phone: Phone,
  note: StickyNote,
  info: Info,
};

const FORMAT: LineFormat = {
  clock,
  reset: (ms) => formatReset(ms),
  approval: permissionModeShortLabel,
};

interface LineAction {
  label: string;
  testID: string;
  onPress: () => void;
  disabled?: boolean;
}

/** The actions a line carries, keyed on its type. */
function useLineActions(entry: ChatEventEntry, chatId: string): LineAction[] {
  const router = useRouter();
  const line = entry.line!;
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = React.useState(false);
  switch (line.type) {
    case 'session_gone':
      return continued
        ? []
        : [
            {
              label: 'Start a linked chat',
              testID: 'session-gone-linked-chat',
              disabled: drafting,
              onPress: () => {
                setDrafting(true);
                draftLinkedChat(chatId).then(
                  (route) => router.push(route as Href),
                  (err: unknown) => {
                    setDrafting(false);
                    useUiStore.getState().pushError(errorCopy.title('linkedChatFailed'), {
                      detail: linkedChatError(err),
                    });
                  },
                );
              },
            },
          ];
    case 'linked_chat':
      return [
        {
          label: 'Open chat',
          testID: 'linked-chat-open',
          onPress: () => router.push(`/chats/${line.chatId}` as Href),
        },
      ];
    default:
      return [];
  }
}

function Body({ body }: { body: LineBody }): React.ReactElement {
  const colors = useTheme();
  if (body.format === 'markdown') return <ChatMarkdown content={body.text} color={colors.ink2} />;
  const text =
    body.format === 'figures'
      ? body.rows.map(([label, value]) => `${label}: ${value}`).join('\n')
      : body.text;
  return (
    <Text
      selectable
      style={{
        ...(body.format === 'text' ? typography.code : typography.meta),
        color: colors.ink2,
      }}
    >
      {text}
    </Text>
  );
}

/** One thing the chat says that is neither message nor reply: an icon, a label, a quiet detail. */
export function SystemLine({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): React.ReactElement {
  const line = entry.line!;
  return line.type === 'call_reply' ? (
    <CallReplyCard reply={line} />
  ) : (
    <LineRow entry={entry} line={line} chatId={chatId} />
  );
}

function LineRow({
  entry,
  line,
  chatId,
}: {
  entry: ChatEventEntry;
  line: DescribableLine;
  chatId: string;
}): React.ReactElement {
  const colors = useTheme();
  const view = describeLine(line, FORMAT);
  const actions = useLineActions(entry, chatId);
  const [open, setOpen] = React.useState(false);
  const Icon = ICONS[view.icon];
  const toneColor =
    view.tone === 'ok'
      ? colors.leaf
      : view.tone === 'warn'
        ? colors.waiting
        : view.tone === 'bad'
          ? colors.red
          : colors.ink3;
  const Chevron = open ? ChevronDown : ChevronRight;
  const main = (
    <>
      <View style={{ marginTop: 3 }}>
        <Icon size={17} color={toneColor} strokeWidth={1.75} />
      </View>
      <Text style={{ flexShrink: 1, fontSize: 15, lineHeight: 24, color: colors.ink3 }}>
        <Text
          style={{ color: view.tone === 'ok' || view.tone === 'bad' ? toneColor : colors.ink2 }}
        >
          {view.label}
        </Text>
        {view.detail !== undefined ? `  ${view.detail}` : ''}
      </Text>
      {view.body ? (
        <View style={{ marginTop: 5 }}>
          <Chevron size={13} color={colors.ink3} />
        </View>
      ) : null}
    </>
  );
  const row = { flexDirection: 'row', alignItems: 'flex-start', gap: 9, flexShrink: 1 } as const;
  return (
    <View testID={`line-${line.type}`} style={{ paddingVertical: 1 }}>
      <View
        style={{ flexDirection: 'row', alignItems: 'flex-start', flexWrap: 'wrap', gap: space.sm }}
      >
        {view.body ? (
          <Pressable
            testID={`line-${line.type}-toggle`}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`${view.label} — tap to ${open ? 'collapse' : 'expand'}`}
            onPress={() => setOpen((v) => !v)}
            style={row}
          >
            {main}
          </Pressable>
        ) : (
          <View style={row}>{main}</View>
        )}
        {actions.map((a) => (
          <Pressable
            key={a.testID}
            testID={a.testID}
            accessibilityRole="button"
            disabled={a.disabled ?? false}
            onPress={a.onPress}
          >
            <Text
              style={{
                fontSize: 15,
                lineHeight: 24,
                color: colors.ink,
                textDecorationLine: 'underline',
              }}
            >
              {a.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {view.body && open ? (
        <View
          testID={`line-${line.type}-body`}
          style={{ marginLeft: 26, marginTop: 2, marginBottom: 6 }}
        >
          <Body body={view.body} />
        </View>
      ) : null}
    </View>
  );
}

/** A run of lines, drawn as one group: 4px between, 16px around. */
export function SystemLines({
  entries,
  chatId,
}: {
  entries: readonly ChatEventEntry[];
  chatId: string;
}): React.ReactElement {
  return (
    <View testID="system-line-group" style={{ gap: 4, marginVertical: 16 }}>
      {entries.map((e) => (
        <SystemLine key={e.key} entry={e} chatId={chatId} />
      ))}
    </View>
  );
}

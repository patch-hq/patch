// What the chat says about itself, as pure functions of the chat's facts. The wire's
// `describeChatStatus` decides what there is, in what order and which are chips; this adds what only
// the phone knows (provider context) and dresses each entry with its icon, detail and actions.

import React from 'react';
import {
  AlarmClock,
  Archive,
  Bell,
  EyeOff,
  Info,
  MessageSquareShare,
  Clock,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import {
  creditPause,
  creditPauseText,
  describeReminderEvery,
  type AboutKind,
  type ChatStatusView,
} from '@patch/wire';
import { type ChatRow, type ProviderContextEntry, formatWakeCountdown } from '@patch/client';
import { cancelWake, writeReminder } from '../../../lib/chatMeta';
import { setChatHidden, toggleArchive, unsnoozeChat } from '../../../lib/chatRowActions';
import { ContextDisclosure } from '../../ContextDisclosure';
import { TextDetail } from './details/TextDetail';
import { WakeDetail } from './details/WakeDetail';
import type { StatusItem } from './types';

/** Everything the builders read, gathered once by `useAboutContext`. */
export interface AboutContext {
  row: ChatRow;
  parentName: string | null | undefined;
  jobName: string | null;
  providerContext: Record<string, ProviderContextEntry> | undefined;
  contextVerbosity: string;
  navigate: (path: string) => void;
}

type Kind = AboutKind | 'context';
/** One row the strip and sheet draw: the wire's entries plus the phone's own. */
export interface StatusEntry {
  kind: Kind;
  text: string;
  /** Beside the text. */
  count?: string | undefined;
  warn?: boolean | undefined;
}

const own = (kind: Kind, text: string, count?: string): StatusEntry => ({ kind, text, count });

/** The chat's about entries (its goal is the strip's own chip), then what only the phone adds: provider context. */
export function aboutEntries(ctx: AboutContext, view: ChatStatusView): StatusEntry[] {
  const { providerContext, contextVerbosity } = ctx;
  const entries: StatusEntry[] = [...view.about];
  if (providerContext && contextVerbosity !== 'off') {
    entries.push(own('context', 'Provider context', String(Object.keys(providerContext).length)));
  }
  return entries;
}

type Dress = Pick<StatusItem, 'icon'> &
  Partial<Pick<StatusItem, 'detail' | 'actions' | 'onPress' | 'clock' | 'kind' | 'testID'>>;

const dress = (icon: LucideIcon, testID: string, rest: Partial<Dress> = {}): Dress => ({
  icon,
  testID,
  ...rest,
});

const DRESS: Record<Kind, (ctx: AboutContext) => Dress> = {
  reminder: ({ row }) => {
    const every = row.reminderEvery;
    return dress(Bell, 'status-reminder', {
      clock: every != null ? () => describeReminderEvery(every) : undefined,
      detail: React.createElement(TextDetail, {
        text: row.reminder ?? '',
        testID: 'reminder-full-text',
      }),
      actions: [
        {
          id: 'clear',
          label: 'Clear reminder',
          danger: true,
          onPress: () => void writeReminder(row.chatId, null),
        },
      ],
    });
  },
  /** A pending self-wake is a scheduled future turn, so it is never invisible. */
  wake: ({ row }) => {
    const wake = row.pendingWake ?? null;
    const pause = creditPause(row);
    return dress(AlarmClock, 'status-wake', {
      clock: wake
        ? (now) => {
            const note = pause === null ? '' : ` · paused · ${creditPauseText(pause, now)}`;
            return `${formatWakeCountdown(wake.fireAt - now)}${note}`;
          }
        : undefined,
      detail: wake ? React.createElement(WakeDetail, { chatId: row.chatId, wake }) : undefined,
      actions: [
        {
          id: 'cancel',
          label: wake?.every === undefined ? 'Cancel wake' : 'Stop loop',
          danger: true,
          onPress: () => void cancelWake(row.chatId),
        },
      ],
    });
  },
  parent: ({ row, navigate }) =>
    dress(MessageSquareShare, 'status-parent', {
      onPress: () => navigate(`/chats/${row.parentChatId}`),
    }),
  job: ({ row, navigate }) =>
    dress(Zap, 'status-job', { onPress: () => navigate(`/settings/job-editor?id=${row.jobId}`) }),
  /** Claude Code's own provider-level context; its default open state is the account's verbosity. */
  context: ({ providerContext, contextVerbosity }) => {
    const entries = Object.entries(providerContext ?? {}).sort(
      ([, a], [, b]) => a.firstSeq - b.firstSeq,
    );
    return dress(Info, 'status-context', {
      detail: React.createElement(
        React.Fragment,
        null,
        entries.map(([providerType, entry]) =>
          React.createElement(ContextDisclosure, {
            key: providerType,
            testID: 'provider-context',
            summary: entry.count > 1 ? `${entry.label} ×${entry.count}` : entry.label,
            text: entry.text,
            defaultOpen: contextVerbosity === 'full',
          }),
        ),
      ),
    });
  },
  archived: ({ row }) =>
    dress(Archive, 'status-archived', {
      actions: [{ id: 'unarchive', label: 'Unarchive', onPress: () => toggleArchive(row) }],
    }),
  hidden: ({ row }) =>
    dress(EyeOff, 'status-hidden', {
      actions: [{ id: 'show', label: 'Show', onPress: () => setChatHidden(row.chatId, false) }],
    }),
  snoozed: ({ row }) =>
    dress(Clock, 'status-snoozed', {
      actions: [{ id: 'unsnooze', label: 'Unsnooze', onPress: () => unsnoozeChat(row.chatId) }],
    }),
};

/** The sheet's row for each entry. */
export function aboutItems(entries: StatusEntry[], ctx: AboutContext): StatusItem[] {
  return entries.map((e) => ({
    ...DRESS[e.kind](ctx),
    id: e.kind,
    tier: 'about' as const,
    summary: e.text,
    count: e.count,
    warn: e.warn,
  }));
}

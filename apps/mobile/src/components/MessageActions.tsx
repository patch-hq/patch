// Copying message text (spec/15 § Chat detail — Copying message text).
//
// Long-pressing any transcript row — a user bubble, the assistant's reply, a
// tool call or its output — opens a small sheet with actions:
//
//   Copy text   — the WHOLE row's text (markdown source, not rendered glyphs)
//                 onto the clipboard, confirmed by a brief "Copied" toast.
//   Select text — a full-screen view of that row as ONE selectable text block,
//                 for copying part of it with the OS selection handles.
//
// A queued message's sheet leads with its own actions — Send now, Edit,
// Remove — so the bubble keeps its full width with no buttons beside it.
//
// A message row (`messageAt` supplied) ALSO toasts the real time the host
// persisted the turn the instant the long-press fires — alongside the sheet,
// not behind a button inside it. There is no hover here: the long-press IS
// the "hover" (web's meta strip, spec/14 § Messages), so the time shows the moment it registers, with no second tap
// to go find it.
//
// Why not native selection in the bubble itself: the markdown renderer draws a
// message as many separate <Text> leaves (one per paragraph, list item, code
// block), and Android selection cannot cross from one to the next — so a
// selection could never span two paragraphs — and a selectable leaf also
// swallows the long-press that opens this sheet. The select view holds the row
// as a single Text, where selection behaves like any other Android text.
//
// Wiring: wrap a row in <MessageLongPress target={…}>, and mount
// <MessageActionsHost /> once on the screen. A copy that fails is an error
// toast, never a silent no-op (NO FALLBACK).

import React from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { base64Of } from '../lib/servedFile';
import { useRouter } from 'expo-router';
import {
  ArrowUp,
  Copy,
  GitFork,
  Pencil,
  RotateCcw,
  Square,
  TextSelect,
  Volume2,
  X,
  type LucideIcon,
} from 'lucide-react-native';
import { createAccountStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore';
import { openSideThreadDraft } from '../lib/sideThreadActions';
import { useExperimental } from '@patch/client';
import { useReadAloud } from '../lib/readAloud';
import { PressableRow } from './ui/PressableRow';
import { MessageEditView, MessageSelectView, Toast } from './MessageTextViews';
import { Sheet } from './ui/Sheet';
import { QUEUE_EDIT_LABEL, QUEUE_PROMOTE_LABEL, QUEUE_REMOVE_LABEL, errorCopy } from '@patch/wire';

/** How long the "Copied" confirmation stays up. */
export const COPIED_TOAST_MS = 1500;

/** spec/15 § Side threads screen — identifies the row for the "Open side
 * thread" sheet item. Only a settled message row carries this (a tool-call/task-notification row has no
 * persisted seq a side thread could fork from, and nor does a row still in
 * flight). */
interface SideThreadOrigin {
  chatId: string;
  seq: number;
}

/** A queued message's own actions, at the top of its sheet (spec/15 § Queued messages). */
export interface QueuedActions {
  /** Send this and every message above it now; absent when it would do nothing. */
  promote: (() => void) | undefined;
  /** Open the message's in-place editor; absent while it is already open. */
  edit: (() => void) | undefined;
  remove: () => void;
}

/** What a long-pressed row offers its sheet. */
export interface MessageTarget {
  /** The row's text; null when it has none (only attachments), so nothing to copy, select, read or quote. */
  text: string | null;
  /** The row's `ChatEventEntry.messageAt`, when it's a message that has one. */
  messageAt?: number | undefined;
  sideThread?: SideThreadOrigin | undefined;
  /** Present on a settled user row: sends it again as a new turn. */
  retry?: (() => void) | undefined;
  /** Present on a settled text-only user row: saves an edited text as a fork. */
  edit?: ((text: string) => void) | undefined;
  /** Present on a settled assistant row: the sheet offers Read aloud under this key. */
  readKey?: string | undefined;
  queued?: QueuedActions | undefined;
}

interface MessageActionState {
  /** The row whose sheet, select view or editor is open. */
  target: MessageTarget | null;
  view: 'sheet' | 'select' | 'edit';
  /** The brief confirmation line, or null. */
  toast: string | null;
  /** Bumped by every `setToast`, so the same line shown twice restarts its timer. */
  toastId: number;
  show(target: MessageTarget): void;
  select(): void;
  startEdit(): void;
  close(): void;
  setToast(toast: string | null): void;
}

const useMessageActionStore = createAccountStore<MessageActionState>((set) => ({
  target: null,
  view: 'sheet',
  toast: null,
  toastId: 0,
  show(target) {
    // A toast still up belongs to the previous row.
    set({ target, view: 'sheet', toast: null });
  },
  select() {
    set({ view: 'select' });
  },
  startEdit() {
    set({ view: 'edit' });
  },
  close() {
    set({ target: null, view: 'sheet' });
  },
  setToast(toast) {
    set((s) => ({ toast, toastId: s.toastId + 1 }));
  },
}));

/** Open the sheet for a row. */
export function showMessageActions(target: MessageTarget): void {
  useMessageActionStore.getState().show(target);
}

/** Test seam: back to closed, no toast. */
export function __resetMessageActions(): void {
  useMessageActionStore.setState({ target: null, view: 'sheet', toast: null });
}

/**
 * The real time a message arrived, toasted the instant a message row's
 * long-press fires. A plain clock time, no date:
 * long-press is reached from a row already in view, so the day it happened
 * is context the surrounding transcript gives.
 */
export function formatMessageTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * Copy `text` to the clipboard and say so. Exported so the select view's own
 * Copy all and any other caller share one path — and one failure message.
 */
export async function copyMessageText(text: string): Promise<void> {
  try {
    await Clipboard.setStringAsync(text);
    useMessageActionStore.getState().setToast('Copied');
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: e as Error });
  }
}

/**
 * Copy the image at `url` (a server path or a local file) to the clipboard as an image and say so.
 */
export async function copyImageToClipboard(url: string): Promise<void> {
  try {
    await Clipboard.setImageAsync(await base64Of(url));
    useMessageActionStore.getState().setToast('Image copied');
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: e as Error });
  }
}

const MessageMenuContext = React.createContext<(() => void) | undefined>(undefined);

/**
 * Opens the sheet of the message this sits in, for the `onLongPress` of anything in it with a tap of its
 * own: the innermost pressable takes the touch, so the row never sees that long-press.
 */
export function useMessageMenu(): (() => void) | undefined {
  return React.useContext(MessageMenuContext);
}

/** How long a press is held before it opens the sheet. */
export const MESSAGE_LONG_PRESS_MS = 350;

/** A transcript row that opens its sheet on long-press, or a plain container when it has nothing to offer. */
export function MessageLongPress({
  target,
  hint,
  onPress,
  style,
  testID,
  children,
}: {
  target: MessageTarget;
  /** A plain tap — a queued message opens its editor on it (spec/04 § Edit). */
  onPress?: () => void;
  /** What a screen reader says the row is, ahead of the long-press hint (a queued row's chip). */
  hint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}): React.ReactElement {
  const { text, messageAt, retry, queued } = target;
  if (text === null && !retry && !queued) {
    return (
      <View style={style} testID={testID}>
        {children}
      </View>
    );
  }
  const openMenu = (): void => {
    showMessageActions(target);
    // The time shows as the long-press fires, with no further tap to find it.
    if (messageAt !== undefined) {
      useMessageActionStore.getState().setToast(formatMessageTime(messageAt));
    }
  };
  return (
    <Pressable
      testID={testID}
      style={style}
      onPress={onPress}
      onLongPress={openMenu}
      delayLongPress={MESSAGE_LONG_PRESS_MS}
      accessibilityHint={
        queued !== undefined
          ? `${hint !== undefined ? `${hint}. ` : ''}Long-press to ${queued.promote ? 'send now, ' : ''}edit or remove`
          : text === null
            ? 'Long-press for actions'
            : 'Long-press to copy or select the text'
      }
    >
      <MessageMenuContext.Provider value={openMenu}>{children}</MessageMenuContext.Provider>
    </Pressable>
  );
}

interface MessageAction {
  testID: string;
  icon: LucideIcon;
  label: string;
  run: () => void;
  /** Keep the sheet open: the action switches to another view. */
  stay?: boolean;
}

/** The sheet, the select view and the toast. Mount once per screen. */
export function MessageActionsHost(): React.ReactElement {
  const router = useRouter();
  const target = useMessageActionStore((s) => s.target);
  const { text = null, sideThread, retry, edit, readKey, queued } = target ?? {};
  const [draft, setDraft] = React.useState('');
  const view = useMessageActionStore((s) => s.view);
  const toast = useMessageActionStore((s) => s.toast);
  const toastId = useMessageActionStore((s) => s.toastId);
  const close = useMessageActionStore((s) => s.close);
  const readAloudOn = useExperimental('experimentalReadAloud');
  const reading = useReadAloud((s) => readKey !== undefined && s.speaking === readKey);

  React.useEffect(() => {
    if (toast === null) return;
    const t = setTimeout(() => useMessageActionStore.getState().setToast(null), COPIED_TOAST_MS);
    return () => clearTimeout(t);
  }, [toast, toastId]);

  const actions: MessageAction[] = [
    ...(queued === undefined
      ? []
      : [
          queued.promote && {
            testID: 'message-action-promote',
            icon: ArrowUp,
            label: QUEUE_PROMOTE_LABEL,
            run: queued.promote,
          },
          queued.edit && {
            testID: 'message-action-queued-edit',
            icon: Pencil,
            label: QUEUE_EDIT_LABEL,
            run: queued.edit,
          },
          {
            testID: 'message-action-remove',
            icon: X,
            label: QUEUE_REMOVE_LABEL,
            run: queued.remove,
          },
        ].filter((x) => !!x)),
    ...(text === null
      ? []
      : [
          {
            testID: 'message-action-copy',
            icon: Copy,
            label: 'Copy text',
            run: () => void copyMessageText(text),
          },
          {
            testID: 'message-action-select',
            icon: TextSelect,
            label: 'Select text',
            stay: true,
            run: () => useMessageActionStore.getState().select(),
          },
        ]),
    ...(text === null || readKey === undefined || !readAloudOn
      ? []
      : [
          {
            testID: 'message-action-read',
            icon: reading ? Square : Volume2,
            label: reading ? 'Stop reading' : 'Read aloud',
            run: () =>
              reading
                ? useReadAloud.getState().stop()
                : useReadAloud.getState().speak(readKey, text),
          },
        ]),
    ...(edit === undefined
      ? []
      : [
          {
            testID: 'message-action-edit',
            icon: Pencil,
            label: 'Edit',
            stay: true,
            run: () => {
              setDraft(text ?? '');
              useMessageActionStore.getState().startEdit();
            },
          },
        ]),
    ...(retry === undefined
      ? []
      : [{ testID: 'message-action-retry', icon: RotateCcw, label: 'Retry', run: retry }]),
    ...(text === null || sideThread === undefined
      ? []
      : [
          {
            testID: 'message-action-side-thread',
            icon: GitFork,
            label: 'Open side thread',
            run: () => {
              openSideThreadDraft(sideThread.chatId, sideThread.seq, text);
              router.push(`/chats/${sideThread.chatId}/threads`);
            },
          },
        ]),
  ];

  return (
    <>
      <Sheet
        testID="message-actions-sheet"
        visible={target !== null && view === 'sheet'}
        onClose={close}
        scroll={false}
        floating={
          toast !== null && view === 'sheet' ? <Toast message={toast} anchor="top" /> : null
        }
      >
        {actions.map((item) => (
          <PressableRow
            key={item.testID}
            testID={item.testID}
            icon={item.icon}
            label={item.label}
            onPress={() => {
              if (item.stay !== true) close();
              item.run();
            }}
          />
        ))}
      </Sheet>

      <MessageEditView
        visible={target !== null && view === 'edit'}
        draft={draft}
        onDraft={setDraft}
        onSave={() => {
          const run = edit;
          close();
          run?.(draft);
        }}
        onCancel={close}
      />
      <MessageSelectView
        visible={text !== null && view === 'select'}
        text={text}
        toast={toast}
        onClose={close}
        onCopyAll={() => text !== null && void copyMessageText(text)}
      />

      {toast !== null && target === null ? <Toast message={toast} /> : null}
    </>
  );
}

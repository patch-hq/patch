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
// not behind a button inside it — mirroring web's hover meta strip (spec/14
// § Messages) as closely as a surface with no hover can: the long-press IS
// the "hover", so the time shows the moment it registers, with no second tap
// to go find it.
//
// Why not native selection in the bubble itself: the markdown renderer draws a
// message as many separate <Text> leaves (one per paragraph, list item, code
// block), and Android selection cannot cross from one to the next — so a
// selection could never span two paragraphs — and a selectable leaf also
// swallows the long-press that opens this sheet. The select view holds the row
// as a single Text, where selection behaves like any other Android text.
//
// Wiring: wrap a row in <MessageLongPress text=… messageAt=…>, and mount
// <MessageActionsHost /> once on the screen. A copy that fails is an error
// toast, never a silent no-op (NO FALLBACK).

import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { standardBase64 } from '../lib/servedFile';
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
} from 'lucide-react-native';
import { create } from 'zustand';
import { useUiStore } from '../stores/uiStore';
import { openSideThreadDraft } from '../lib/sideThreadActions';
import { speakOrToast, useReadAloud } from '../lib/readAloud';
import { fonts, radii, space, typography, useTheme } from '../lib/theme';
import { QUEUE_EDIT_LABEL, QUEUE_PROMOTE_LABEL, QUEUE_REMOVE_LABEL, errorCopy } from '@patch/wire';

/** How long the "Copied" confirmation stays up. */
export const COPIED_TOAST_MS = 1500;

/** spec/15 § Side threads screen — identifies the row for the "Open side
 * thread" sheet item. Only a settled message row carries this (mirrors web's
 * `canSideThread` restriction — a tool-call/task-notification row has no
 * persisted seq a side thread could fork from, and nor does a row still in
 * flight). */
interface SideThreadOrigin {
  chatId: string;
  seq: number;
}

/** A queued message's own actions, at the top of its sheet (spec/15 § Queued messages). */
export interface QueuedActions {
  /** Send this and every message above it now; absent when the model can't interrupt. */
  promote: (() => void) | undefined;
  /** Open the message's in-place editor; absent while it is already open. */
  edit: (() => void) | undefined;
  remove: () => void;
}

interface MessageActionState {
  /** The row's text while the sheet or the select view is open. */
  text: string | null;
  /** `ChatEventEntry.messageAt` for the row, when the row is a message with one. */
  messageAt: number | undefined;
  sideThread: SideThreadOrigin | undefined;
  /** Present on a settled user row: sends its text again as a new turn. */
  retry: (() => void) | undefined;
  /** Present on a settled text-only user row: saves an edited text as a fork. */
  edit: ((text: string) => void) | undefined;
  /** Present on a settled assistant row: the sheet offers Read aloud under this key. */
  readKey: string | undefined;
  queued: QueuedActions | undefined;
  view: 'sheet' | 'select' | 'edit';
  /** The brief confirmation line, or null. */
  toast: string | null;
  /** Bumped by every `setToast`, so the same line shown twice restarts its timer. */
  toastId: number;
  show(
    text: string,
    messageAt?: number,
    sideThread?: SideThreadOrigin,
    retry?: () => void,
    edit?: (text: string) => void,
    readKey?: string,
    queued?: QueuedActions,
  ): void;
  select(): void;
  startEdit(): void;
  close(): void;
  setToast(toast: string | null): void;
}

const useMessageActionStore = create<MessageActionState>((set) => ({
  text: null,
  messageAt: undefined,
  sideThread: undefined,
  retry: undefined,
  edit: undefined,
  readKey: undefined,
  queued: undefined,
  view: 'sheet',
  toast: null,
  toastId: 0,
  show(text, messageAt, sideThread, retry, edit, readKey, queued) {
    // Clear any toast still lingering from a previous row's long-press —
    // this one hasn't earned a toast yet (MessageLongPress sets it right
    // after, for a row with a messageAt).
    set({
      text,
      messageAt,
      sideThread,
      retry,
      edit,
      readKey,
      queued,
      view: 'sheet',
      toast: null,
    });
  },
  select() {
    set({ view: 'select' });
  },
  startEdit() {
    set({ view: 'edit' });
  },
  close() {
    set({
      text: null,
      messageAt: undefined,
      sideThread: undefined,
      retry: undefined,
      edit: undefined,
      readKey: undefined,
      queued: undefined,
      view: 'sheet',
    });
  },
  setToast(toast) {
    set((s) => ({ toast, toastId: s.toastId + 1 }));
  },
}));

/** Open the copy/select sheet for `text`, optionally carrying the row's real
 * message time and/or its side-thread fork point. */
export function showMessageActions(
  text: string,
  messageAt?: number,
  sideThread?: SideThreadOrigin,
  retry?: () => void,
  edit?: (text: string) => void,
  readKey?: string,
  queued?: QueuedActions,
): void {
  useMessageActionStore.getState().show(text, messageAt, sideThread, retry, edit, readKey, queued);
}

/** Test seam: back to closed, no toast. */
export function __resetMessageActions(): void {
  useMessageActionStore.setState({
    text: null,
    messageAt: undefined,
    sideThread: undefined,
    retry: undefined,
    edit: undefined,
    queued: undefined,
    view: 'sheet',
    toast: null,
  });
}

/**
 * The real time a message arrived, toasted the instant a message row's
 * long-press fires — mirrors web's `formatMessageTime`
 * (packages/web/src/routes/ChatRoute.tsx). A plain clock time, no date:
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
 * Copy the image served at `url` to the clipboard as an image and say so. The
 * bytes are fetched (the relay-aware `fetch`, so a relayed route works) rather
 * than read from disk, so it is the same path whichever route the device is on.
 */
export async function copyImageToClipboard(url: string): Promise<void> {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
    await Clipboard.setImageAsync(standardBase64(new Uint8Array(await res.arrayBuffer())));
    useMessageActionStore.getState().setToast('Image copied');
  } catch (e) {
    useUiStore.getState().pushError(errorCopy.failed('copy'), { detail: e as Error });
  }
}

/**
 * A transcript row that opens the copy/select sheet on long-press. `text` null
 * (a row with nothing to copy, e.g. an attachment-only message) makes it a
 * plain container with no long-press at all rather than a sheet that copies
 * nothing.
 */
export function MessageLongPress({
  text,
  messageAt,
  sideThread,
  retry,
  edit,
  readKey,
  queued,
  hint,
  onPress,
  style,
  testID,
  children,
}: {
  text: string | null;
  /** A plain tap — a queued message opens its editor on it (spec/04 § Edit). */
  onPress?: () => void;
  /** The row's `ChatEventEntry.messageAt`, when it's a message that has one. */
  messageAt?: number;
  /** spec/15 § Side threads screen TRIGGER — present on a settled message row. */
  sideThread?: SideThreadOrigin;
  /** A settled user row: the sheet offers Retry, sending this text again as a new turn. */
  retry?: () => void;
  /** A settled text-only user row: the sheet offers Edit, forking with the new text. */
  edit?: (text: string) => void;
  /** A settled assistant row: the sheet offers Read aloud / Stop reading. */
  readKey?: string;
  /** A queued row: the sheet leads with Send now, Edit and Remove. */
  queued?: QueuedActions;
  /** What a screen reader says the row is, ahead of the long-press hint (a queued row's chip). */
  hint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}): React.ReactElement {
  if (text === null) {
    return (
      <View style={style} testID={testID}>
        {children}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      style={style}
      onPress={onPress}
      onLongPress={() => {
        showMessageActions(text, messageAt, sideThread, retry, edit, readKey, queued);
        // The time toasts the instant the long-press fires, not after a
        // further tap inside the sheet it just opened (that was the whole
        // complaint: a message row's time cost a long-press AND a button).
        if (messageAt !== undefined) {
          useMessageActionStore.getState().setToast(formatMessageTime(messageAt));
        }
      }}
      delayLongPress={350}
      accessibilityHint={
        queued !== undefined
          ? `${hint !== undefined ? `${hint}. ` : ''}Long-press to send now, edit or remove`
          : 'Long-press to copy or select the text'
      }
    >
      {children}
    </Pressable>
  );
}

function SheetItem({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  testID: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
        backgroundColor: pressed ? colors.divider : 'transparent',
      })}
    >
      <View style={{ width: 24 }}>{icon}</View>
      <Text
        style={{ marginLeft: space.md, fontSize: 15, fontFamily: fonts.body, color: colors.ink }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** The sheet, the select view and the toast. Mount once per screen. */
export function MessageActionsHost(): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const text = useMessageActionStore((s) => s.text);
  const sideThread = useMessageActionStore((s) => s.sideThread);
  const retry = useMessageActionStore((s) => s.retry);
  const edit = useMessageActionStore((s) => s.edit);
  const [draft, setDraft] = React.useState('');
  const view = useMessageActionStore((s) => s.view);
  const toast = useMessageActionStore((s) => s.toast);
  const toastId = useMessageActionStore((s) => s.toastId);
  const close = useMessageActionStore((s) => s.close);
  const readKey = useMessageActionStore((s) => s.readKey);
  const queued = useMessageActionStore((s) => s.queued);
  const reading = useReadAloud((s) => readKey !== undefined && s.speaking === readKey);

  React.useEffect(() => {
    if (toast === null) return;
    const t = setTimeout(() => useMessageActionStore.getState().setToast(null), COPIED_TOAST_MS);
    return () => clearTimeout(t);
  }, [toast, toastId]);

  return (
    <>
      <Modal
        visible={text !== null && view === 'sheet'}
        transparent
        animationType="fade"
        onRequestClose={close}
      >
        <Pressable
          style={{ flex: 1, backgroundColor: colors.shade }}
          onPress={close}
          accessibilityLabel="Dismiss"
        >
          <View style={{ flex: 1 }} />
          <Pressable
            onPress={() => {}}
            testID="message-actions-sheet"
            style={{
              backgroundColor: colors.paperRaised,
              borderTopLeftRadius: radii.lg,
              borderTopRightRadius: radii.lg,
              paddingTop: space.sm,
              // The Modal is its own window: clear the system nav bar once.
              paddingBottom: insets.bottom + space.md,
            }}
          >
            {queued !== undefined ? (
              <>
                {queued.promote !== undefined ? (
                  <SheetItem
                    testID="message-action-promote"
                    icon={<ArrowUp size={18} color={colors.ink2} />}
                    label={QUEUE_PROMOTE_LABEL}
                    onPress={() => {
                      const run = queued.promote;
                      close();
                      run?.();
                    }}
                  />
                ) : null}
                {queued.edit !== undefined ? (
                  <SheetItem
                    testID="message-action-queued-edit"
                    icon={<Pencil size={18} color={colors.ink2} />}
                    label={QUEUE_EDIT_LABEL}
                    onPress={() => {
                      const run = queued.edit;
                      close();
                      run?.();
                    }}
                  />
                ) : null}
                <SheetItem
                  testID="message-action-remove"
                  icon={<X size={18} color={colors.ink2} />}
                  label={QUEUE_REMOVE_LABEL}
                  onPress={() => {
                    const run = queued.remove;
                    close();
                    run();
                  }}
                />
                <View
                  style={{
                    height: 1,
                    backgroundColor: colors.divider,
                    marginVertical: space.xs,
                  }}
                />
              </>
            ) : null}
            <SheetItem
              testID="message-action-copy"
              icon={<Copy size={18} color={colors.ink2} />}
              label="Copy text"
              onPress={() => {
                const t = text;
                close();
                if (t !== null) void copyMessageText(t);
              }}
            />
            <SheetItem
              testID="message-action-select"
              icon={<TextSelect size={18} color={colors.ink2} />}
              label="Select text"
              onPress={() => useMessageActionStore.getState().select()}
            />
            {readKey !== undefined ? (
              <SheetItem
                testID="message-action-read"
                icon={
                  reading ? (
                    <Square size={18} color={colors.ink2} />
                  ) : (
                    <Volume2 size={18} color={colors.ink2} />
                  )
                }
                label={reading ? 'Stop reading' : 'Read aloud'}
                onPress={() => {
                  const t = text;
                  close();
                  if (reading) useReadAloud.getState().stop();
                  else if (t !== null) speakOrToast(readKey, t);
                }}
              />
            ) : null}
            {edit !== undefined ? (
              <SheetItem
                testID="message-action-edit"
                icon={<Pencil size={18} color={colors.ink2} />}
                label="Edit"
                onPress={() => {
                  setDraft(text ?? '');
                  useMessageActionStore.getState().startEdit();
                }}
              />
            ) : null}
            {retry !== undefined ? (
              <SheetItem
                testID="message-action-retry"
                icon={<RotateCcw size={18} color={colors.ink2} />}
                label="Retry"
                onPress={() => {
                  const run = retry;
                  close();
                  run();
                }}
              />
            ) : null}
            {sideThread !== undefined ? (
              <SheetItem
                testID="message-action-side-thread"
                icon={<GitFork size={18} color={colors.ink2} />}
                label="Open side thread"
                onPress={() => {
                  const t = text;
                  const origin = sideThread;
                  close();
                  if (t === null) return;
                  openSideThreadDraft(origin.chatId, origin.seq, t);
                  router.push(`/chats/${origin.chatId}/threads`);
                }}
              />
            ) : null}
          </Pressable>
          {toast !== null && view === 'sheet' ? <Toast message={toast} anchor="top" /> : null}
        </Pressable>
      </Modal>

      <Modal
        visible={text !== null && view === 'edit'}
        transparent
        animationType="fade"
        onRequestClose={close}
      >
        <View
          testID="message-edit-view"
          style={{
            flex: 1,
            backgroundColor: colors.paper,
            paddingTop: insets.top + space.sm,
            paddingBottom: insets.bottom + space.sm,
            paddingHorizontal: space.md,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <Pressable
              testID="message-edit-cancel"
              onPress={close}
              accessibilityRole="button"
              style={{ padding: space.sm }}
            >
              <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink2 }}>
                Cancel
              </Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            <Pressable
              testID="message-edit-save"
              onPress={() => {
                const run = edit;
                const next = draft;
                close();
                run?.(next);
              }}
              accessibilityRole="button"
              style={{ padding: space.sm }}
            >
              <Text style={{ fontSize: 15, fontFamily: fonts.body, color: colors.ink }}>Save</Text>
            </Pressable>
          </View>
          <TextInput
            testID="message-edit-input"
            value={draft}
            onChangeText={setDraft}
            multiline
            autoFocus
            style={{
              flex: 1,
              textAlignVertical: 'top',
              fontSize: 16,
              fontFamily: fonts.body,
              color: colors.ink,
              paddingTop: space.md,
            }}
          />
        </View>
      </Modal>

      <Modal
        visible={text !== null && view === 'select'}
        animationType="none"
        onRequestClose={close}
      >
        <View
          testID="message-select-view"
          style={{
            flex: 1,
            backgroundColor: colors.paper,
            paddingTop: insets.top + space.sm,
            paddingBottom: insets.bottom,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md }}>
            <Pressable
              onPress={close}
              style={{ padding: space.sm }}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <X size={22} color={colors.ink} />
            </Pressable>
            <Text style={{ ...typography.title, flex: 1, color: colors.ink }}>Select text</Text>
            <Pressable
              testID="message-select-copy-all"
              onPress={() => {
                if (text !== null) void copyMessageText(text);
              }}
              style={{ padding: space.sm }}
              accessibilityRole="button"
              accessibilityLabel="Copy all"
            >
              <Copy size={20} color={colors.ink2} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: space.lg }}>
            <Text
              testID="message-select-text"
              selectable
              style={{ color: colors.ink, fontSize: 16, lineHeight: 24, fontFamily: fonts.body }}
            >
              {text}
            </Text>
          </ScrollView>
          {toast !== null && view === 'select' ? <Toast message={toast} /> : null}
        </View>
      </Modal>

      {toast !== null && text === null ? <Toast message={toast} /> : null}
    </>
  );
}

function Toast({
  message,
  anchor = 'bottom',
}: {
  message: string;
  /** 'top': the sheet is open underneath and would otherwise sit behind it. */
  anchor?: 'top' | 'bottom';
}): React.ReactElement {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        ...(anchor === 'top' ? { top: insets.top + space.lg } : { bottom: space.xxxl * 2 }),
        alignItems: 'center',
      }}
    >
      <Text
        testID="message-copied-toast"
        accessibilityLiveRegion="polite"
        style={{
          color: colors.paper,
          backgroundColor: colors.ink,
          paddingHorizontal: space.lg,
          paddingVertical: space.sm,
          borderRadius: radii.lg,
          overflow: 'hidden',
          fontFamily: fonts.bodyBold,
          fontSize: 14,
        }}
      >
        {message}
      </Text>
    </View>
  );
}

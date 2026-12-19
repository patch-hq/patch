// ErrorToasts — the toast stack (spec/15 § Toasts; mobile mirror of web's). NO FALLBACK: every failed
// REST/WS/upload path pushes to `uiStore`, so without this the failure is invisible and the control that triggered
// it reads as a dead no-op.
//
// Rendered once at the root layout, above every screen and overlay except a ringing call, pinned to the top below the status bar so a toast
// never covers the composer. Each toast is a level icon, a bold title, an optional detail (six lines; a tap on the toast
// opens it in full), an optional action and a × to dismiss. An error stays until it is dismissed; info and ok leave by themselves after a few seconds, and wait
// while a finger is on them. A success has no ×. Up to three show at once; older ones wait behind.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react-native';
import { TOAST_STACK_MAX, TOAST_TTL_MS, type UiError, useUiStore } from '../stores/uiStore';
import { fonts, space, useTheme } from '../lib/theme';

/** Detail lines shown before a tap opens the rest: every table sentence fits, a long host message does not. */
const DETAIL_LINES = 6;

export { TOAST_TTL_MS };

/** A toast's elevation: below a ringing call's sheet, which must never be covered. */
export const TOAST_ELEVATION = 6;

export function ErrorToasts(): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const errors = useUiStore((s) => s.errors);
  if (errors.length === 0) return null;
  return (
    <View
      testID="error-toasts"
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: insets.top,
        paddingHorizontal: 10,
        paddingTop: 8,
        gap: space.sm,
      }}
    >
      {errors.slice(-TOAST_STACK_MAX).map((e) => (
        <Toast key={e.id} toast={e} />
      ))}
    </View>
  );
}

function Toast({ toast: e }: { toast: UiError }): React.ReactElement {
  const colors = useTheme();
  const dismiss = useUiStore((s) => s.dismissError);
  const [paused, setPaused] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const left = React.useRef(TOAST_TTL_MS);
  const startedAt = React.useRef(0);
  const transient = e.level !== 'error';
  // A repeat of a transient toast is a new toast (new id); the clock stops while a finger is on it.
  React.useEffect(() => {
    if (!transient || paused) return;
    startedAt.current = Date.now();
    const t = setTimeout(() => dismiss(e.id), left.current);
    return () => {
      clearTimeout(t);
      left.current = Math.max(0, left.current - (Date.now() - startedAt.current));
    };
  }, [transient, paused, dismiss, e.id]);

  const Icon = e.level === 'error' ? CircleAlert : e.level === 'ok' ? CircleCheck : Info;
  const tone = e.level === 'error' ? colors.red : e.level === 'ok' ? colors.leaf : colors.ink3;
  return (
    <View
      testID={`toast-${e.id}`}
      accessibilityRole="alert"
      accessibilityLiveRegion={e.level === 'error' ? 'assertive' : 'polite'}
      onTouchStart={() => setPaused(true)}
      onTouchEnd={() => setPaused(false)}
      onTouchCancel={() => setPaused(false)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 52,
        paddingVertical: 8,
        paddingLeft: 14,
        paddingRight: e.level === 'ok' ? 16 : 6,
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: 14,
        alignSelf: 'center',
        width: '100%',
        maxWidth: 460,
        elevation: TOAST_ELEVATION,
      }}
    >
      <Icon size={20} color={tone} testID={`toast-icon-${e.level}`} />
      <Pressable
        testID="toast-body"
        accessibilityRole={e.detail ? 'button' : undefined}
        accessibilityState={e.detail ? { expanded: open } : undefined}
        disabled={!e.detail}
        onPress={() => setOpen((o) => !o)}
        style={{ flex: 1, minWidth: 0 }}
      >
        <Text
          testID="toast-title"
          style={{
            color: colors.ink,
            fontFamily: fonts.bodyMedium,
            fontSize: 15,
            fontWeight: '600',
          }}
        >
          {e.message}
        </Text>
        {e.detail ? (
          <Text
            testID="toast-detail"
            numberOfLines={open ? undefined : DETAIL_LINES}
            style={{ color: colors.ink3, fontSize: 14 }}
          >
            {e.detail}
          </Text>
        ) : null}
      </Pressable>
      {e.action ? (
        <Pressable
          testID="toast-action"
          accessibilityRole="button"
          onPress={() => {
            e.action?.run();
            dismiss(e.id);
          }}
          style={{ minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' }}
        >
          <Text style={{ color: colors.leaf, fontFamily: fonts.bodyMedium, fontWeight: '600' }}>
            {e.action.label}
          </Text>
        </Pressable>
      ) : null}
      {e.level === 'ok' ? null : (
        <Pressable
          testID="toast-dismiss"
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={() => dismiss(e.id)}
          style={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <X size={18} color={colors.ink3} />
        </Pressable>
      )}
    </View>
  );
}

// A new device is asking to sign in (spec/10 § Surface linking). Allow reveals
// the six-digit code to type on that device; Deny turns it away. Mounted at the
// root layout; renders only while a request is waiting or a code is showing.

import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { signInPrompt } from '@patch/wire';
import { api, ApiError } from '../api/rest';
import { useSignInStore } from '@patch/client';
import { usePresenceStore } from '../stores/presenceStore';
import { fixed, fonts, radii, space, textMin, useTheme } from '../lib/theme';

export function SignInApprovalSheet(): React.ReactElement | null {
  const colors = useTheme();
  const requests = useSignInStore((s) => s.requests);
  const surfaceId = usePresenceStore((s) => s.surfaceId);
  const [now, setNow] = useState(() => Date.now());
  const [shown, setShown] = useState<{ id: string; label: string; code: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A live event names the request but not where it came from.
  const lacking = requests
    .filter((r) => r.context === undefined)
    .map((r) => r.id)
    .join(',');

  // Re-checks every 30s. A failed check is logged, not shown: the connection
  // banner already says the server is unreachable, and the next check recovers.
  useEffect(() => {
    if (surfaceId === null) return;
    let cancelled = false;
    const check = (): void => {
      const since = useSignInStore.getState().seq;
      api
        .signInPending()
        .then((r) => {
          if (cancelled) return;
          // The server's list is the truth: a request it cancelled or answered
          // elsewhere whose `signin.resolved` never reached this phone goes too.
          useSignInStore.getState().replace(r.requests, since);
        })
        .catch((e: unknown) => {
          if (!cancelled)
            console.error(`Could not check for sign-in requests: ${(e as Error).message}`);
        });
    };
    check();
    const t = setInterval(check, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [surfaceId]);

  // Fetches once when one appears.
  useEffect(() => {
    if (surfaceId === null || lacking === '') return;
    let cancelled = false;
    const since = useSignInStore.getState().seq;
    api
      .signInPending()
      .then((r) => {
        if (cancelled) return;
        useSignInStore.getState().replace(r.requests, since);
      })
      .catch((e: unknown) => {
        if (!cancelled)
          console.error(
            `Could not load where the sign-in request came from: ${(e as Error).message}`,
          );
      });
    return () => {
      cancelled = true;
    };
  }, [surfaceId, lacking]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  const current = requests.find((r) => r.expiresAt > now);

  const answer = async (id: string, allow: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (allow) {
        const r = await api.signInApprove(id);
        setShown({ id, label: r.label, code: r.code });
      } else {
        await api.signInDeny(id);
      }
      useSignInStore.getState().remove(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        // Gone for good (expired, or superseded by the device's newer request): drop it
        // and show whatever the server still has waiting.
        useSignInStore.getState().remove(id);
        const since = useSignInStore.getState().seq;
        api
          .signInPending()
          .then((r) => useSignInStore.getState().replace(r.requests, since))
          .catch((err: unknown) =>
            console.error(`Could not check for sign-in requests: ${(err as Error).message}`),
          );
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  // Withdraws an approval: the code stops working and the asking device is told it was denied.
  const cancel = async (id: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api.signInDeny(id);
      setShown(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (shown === null && current === undefined && error === null) return null;

  const button = (label: string, onPress: () => void, primary: boolean): React.ReactElement => (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityLabel={label}
      style={{
        backgroundColor: primary ? colors.leaf : 'transparent',
        borderWidth: primary ? 0 : 1,
        borderColor: fixed.onShade2,
        paddingHorizontal: space.lg,
        paddingVertical: space.sm,
        borderRadius: radii.md,
        marginLeft: space.sm,
      }}
    >
      <Text
        style={{ color: primary ? colors.onAccent : fixed.onShade, fontFamily: fonts.bodyMedium }}
      >
        {label}
      </Text>
    </Pressable>
  );

  const prompt =
    current === undefined ? undefined : signInPrompt(current.label, current.context, now);

  return (
    <View
      testID="signin-sheet"
      style={{
        position: 'absolute',
        top: 32,
        left: space.lg,
        right: space.lg,
        backgroundColor: colors.shade,
        borderRadius: radii.lg,
        padding: space.lg,
      }}
    >
      {shown !== null ? (
        <>
          <Text style={{ color: fixed.onShade2 }}>Type this code on {shown.label}</Text>
          <Text
            testID="signin-code"
            selectable
            style={{
              color: fixed.onShade,
              fontFamily: fonts.bodyBold,
              fontSize: 36,
              letterSpacing: 8,
              textAlign: 'center',
              marginVertical: space.md,
            }}
          >
            {shown.code}
          </Text>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
            {button('Cancel sign-in', () => void cancel(shown.id), false)}
            {button('Done', () => setShown(null), true)}
          </View>
        </>
      ) : current !== undefined && prompt !== undefined ? (
        <>
          <Text
            testID="signin-title"
            style={{
              color: prompt.warning ? colors.red : fixed.onShade,
              fontFamily: fonts.bodyBold,
            }}
          >
            {prompt.title}
          </Text>
          <Text
            testID="signin-detail"
            style={{ color: fixed.onShade2, fontSize: textMin, marginTop: space.sm }}
          >
            {prompt.detail}
          </Text>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: space.md }}>
            {button('Deny', () => void answer(current.id, false), prompt.warning)}
            {button('Allow', () => void answer(current.id, true), !prompt.warning)}
          </View>
        </>
      ) : null}
      {error !== null ? (
        <>
          <Text testID="signin-error" style={{ color: fixed.onShade, marginTop: space.sm }}>
            {error}
          </Text>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: space.sm }}>
            {button(
              'Dismiss',
              () => {
                setError(null);
              },
              false,
            )}
          </View>
        </>
      ) : null}
    </View>
  );
}

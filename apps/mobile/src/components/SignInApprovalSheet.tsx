// A new device is asking to sign in (spec/10 § Sign-in by approval). The
// phone draws the same flow as the web dialog, from the shared `useSignInStore`,
// on the app's own Dialog: "<device> wants to sign in" with Deny and Allow, the
// code in six boxes, then "<device> is signed in", which closes by itself.
// Mounted at the root layout; renders only while one of those is showing.

import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CircleCheck, X } from 'lucide-react-native';
import { signInPrompt } from '@patch/wire';
import {
  approvalView,
  requestsLackingContext,
  signInApi,
  usePresenceStore,
  useSignInStore,
} from '@patch/client';
import { radii, space, TAP_TARGET, typography, useTheme } from '../lib/theme';
import { Dialog } from './ui/Dialog';
import { SheetActions, SheetButton } from './ui/SheetActions';

const TICK_MS = 5000;
const RECHECK_MS = 30_000;
const CODE_LENGTH = 6;

/** The code as six boxes, the same as the new device's (web CodeCells). */
function CodeCells({ code, label }: { code: string; label: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="signin-code"
      accessible
      accessibilityLabel={`${label} ${code}`}
      style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}
    >
      {Array.from({ length: CODE_LENGTH }, (_, i) => (
        <View
          key={i}
          style={{
            width: 42,
            height: 54,
            marginLeft: i === 3 ? space.md : 0,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: radii.radius,
            backgroundColor: colors.bgSoft,
          }}
        >
          <Text
            selectable
            style={{ fontSize: 26, color: colors.ink, fontVariant: ['tabular-nums'] }}
          >
            {code[i] ?? ''}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function SignInApprovalSheet(): React.ReactElement | null {
  const colors = useTheme();
  const store = useSignInStore();
  const surfaceId = usePresenceStore((s) => s.surfaceId);
  const [now, setNow] = useState(() => Date.now());
  const lacking = requestsLackingContext(store.requests);

  // The server's list is the truth: a request it cancelled or answered elsewhere
  // whose `signin.resolved` never reached this phone goes too.
  useEffect(() => {
    if (surfaceId === null) return;
    void useSignInStore.getState().refresh(signInApi);
    const t = setInterval(() => void useSignInStore.getState().refresh(signInApi), RECHECK_MS);
    return () => clearInterval(t);
  }, [surfaceId]);

  // A live event names the request but not where it came from: fetch once when one appears.
  useEffect(() => {
    if (surfaceId === null || lacking === '') return;
    void useSignInStore.getState().refresh(signInApi);
  }, [surfaceId, lacking]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  const view = approvalView(store, now);
  if (view === null && store.error === null) return null;

  const title = (text: string, testID: string, warn = false, action?: React.ReactNode) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
      {view?.kind === 'signed-in' ? (
        <CircleCheck size={22} color={colors.leaf} accessibilityElementsHidden />
      ) : null}
      <Text
        testID={testID}
        accessibilityRole="header"
        style={{ ...typography.title, flex: 1, color: warn ? colors.red : colors.ink }}
      >
        {text}
      </Text>
      {action}
    </View>
  );

  const close = (onPress: () => void) => (
    <Pressable
      testID="signin-cancel"
      accessibilityRole="button"
      accessibilityLabel="Cancel"
      disabled={store.busy}
      onPress={onPress}
      hitSlop={space.sm}
      style={{
        width: TAP_TARGET,
        height: TAP_TARGET,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <X size={22} color={colors.ink3} />
    </Pressable>
  );

  if (store.error !== null) {
    const dismiss = () => store.dismissError();
    return (
      <Dialog testID="signin-sheet" onClose={dismiss}>
        {title(store.error, 'signin-error', true, close(dismiss))}
      </Dialog>
    );
  }

  if (view?.kind === 'signed-in') {
    return (
      <Dialog testID="signin-sheet" onClose={() => {}}>
        {title(`${view.label} is signed in`, 'signin-done')}
      </Dialog>
    );
  }

  if (view?.kind === 'code') {
    const label = `Code for ${view.shown.label}`;
    const cancel = () => void store.cancel(signInApi);
    return (
      <Dialog testID="signin-sheet" onClose={cancel}>
        {title(label, 'signin-code-title', false, close(cancel))}
        <CodeCells code={view.shown.code} label={label} />
      </Dialog>
    );
  }

  if (view?.kind !== 'request') return null;
  const { request } = view;
  const prompt = signInPrompt(request.label, request.context);
  const deny = (
    <SheetButton
      key="deny"
      testID="signin-deny"
      label="Deny"
      primary={prompt.warning}
      disabled={store.busy}
      onPress={() => void store.deny(signInApi, request.id)}
    />
  );
  const allow = (
    <SheetButton
      key="allow"
      testID="signin-allow"
      label="Allow"
      primary={!prompt.warning}
      disabled={store.busy}
      onPress={() => void store.allow(signInApi, request)}
    />
  );
  return (
    // A request is answered, not dismissed: the scrim does nothing.
    <Dialog testID="signin-sheet" onClose={() => {}}>
      {title(prompt.title, 'signin-title', prompt.warning)}
      <View style={{ marginTop: space.md }}>
        <SheetActions>{prompt.warning ? [allow, deny] : [deny, allow]}</SheetActions>
      </View>
    </Dialog>
  );
}

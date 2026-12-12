// A webhook's settings on the phone: who sends to it, the URL to give them and the secret that
// proves it, which can be shown, copied and rotated (spec/08 § Secret rotation). Changing the
// sender or deleting the webhook is on web.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Copy, Eye, EyeOff, RotateCw } from 'lucide-react-native';
import type { KeepOldFor, WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../../api/rest';
import { apiUrl } from '../../config';
import { KEEP_WORDS, senderName } from '../../lib/webhooks';
import { fonts, radii, space, textMin, typography, useTheme } from '../../lib/theme';

const MASK = '•'.repeat(24);

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: fonts.bodyMedium, fontSize: textMin + 1, color: colors.ink3 }}>
        {label}
      </Text>
      {children}
    </View>
  );
}

function Box({
  testID,
  text,
  actions,
}: {
  testID: string;
  text: string;
  actions?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.md,
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.md,
        paddingHorizontal: space.md,
        paddingVertical: space.sm,
      }}
    >
      <Text
        testID={testID}
        selectable
        numberOfLines={1}
        style={{ ...typography.body, fontSize: textMin + 1, flex: 1, color: colors.ink }}
      >
        {text}
      </Text>
      {actions}
    </View>
  );
}

function IconButton({
  testID,
  label,
  onPress,
  children,
}: {
  testID: string;
  label: string;
  onPress(): void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
    >
      {children}
    </Pressable>
  );
}

export function SettingsTab({
  address,
  onChanged,
}: {
  address: WebhookAddressView;
  /** The address changed on the server (a rotation): read it again. */
  onChanged(): void;
}): React.ReactElement {
  const colors = useTheme();
  const [shown, setShown] = React.useState(false);
  const [rotating, setRotating] = React.useState(false);
  const [keep, setKeep] = React.useState<KeepOldFor>('24h');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const url = apiUrl(`/api/webhooks/${address.id}`);
  const secret = address.secret ?? '';

  const run = (job: () => Promise<unknown>, after: () => void): void => {
    setBusy(true);
    setError(null);
    void job()
      .then(() => {
        after();
        onChanged();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <View testID="wh-settings" style={{ gap: space.lg }}>
      <Field label="Sender">
        <Box testID="wh-sender" text={senderName(address)} />
      </Field>
      <Field label="URL">
        <Box
          testID="wh-url"
          text={url}
          actions={
            <IconButton
              testID="wh-url-copy"
              label="Copy URL"
              onPress={() => void Clipboard.setStringAsync(url)}
            >
              <Copy size={18} color={colors.ink2} />
            </IconButton>
          }
        />
      </Field>
      {address.check.type === 'none' ? null : (
        <Field label="Secret">
          <Box
            testID="wh-secret"
            text={shown ? secret : MASK}
            actions={
              <>
                <IconButton
                  testID="wh-secret-show"
                  label={shown ? 'Hide secret' : 'Show secret'}
                  onPress={() => setShown((s) => !s)}
                >
                  {shown ? (
                    <EyeOff size={18} color={colors.ink2} />
                  ) : (
                    <Eye size={18} color={colors.ink2} />
                  )}
                </IconButton>
                <IconButton
                  testID="wh-secret-copy"
                  label="Copy secret"
                  onPress={() => void Clipboard.setStringAsync(secret)}
                >
                  <Copy size={18} color={colors.ink2} />
                </IconButton>
                <IconButton
                  testID="wh-rotate"
                  label="Rotate secret"
                  onPress={() => setRotating((r) => !r)}
                >
                  <RotateCw size={18} color={colors.ink2} />
                </IconButton>
              </>
            }
          />
          {address.previousSecret ? (
            <View testID="wh-old-secret" style={{ gap: 4 }}>
              <Text style={{ color: colors.ink3, fontSize: textMin + 1 }}>
                {`Previous secret still accepted until ${new Date(address.previousSecret.until).toLocaleString('en-GB')}`}
              </Text>
              <Pressable
                testID="wh-end-old"
                accessibilityRole="button"
                disabled={busy}
                onPress={() =>
                  run(
                    () => api.endPreviousWebhookSecret(address.id),
                    () => undefined,
                  )
                }
              >
                <Text style={{ color: colors.leaf, fontFamily: fonts.bodyMedium }}>End now</Text>
              </Pressable>
            </View>
          ) : null}
        </Field>
      )}
      {rotating ? (
        <View
          testID="wh-rotate-panel"
          style={{
            gap: space.md,
            padding: space.lg,
            borderWidth: 1,
            borderColor: colors.lineSoft,
            borderRadius: radii.lg - 4,
            backgroundColor: colors.paperRaised,
          }}
        >
          <Text style={{ fontFamily: fonts.bodyBold, color: colors.ink }}>Rotate secret</Text>
          <Text style={{ color: colors.ink3, fontSize: textMin + 1 }}>
            Keep the old secret working for
          </Text>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {KEEP_WORDS.map(([v, label]) => {
              const on = v === keep;
              return (
                <Pressable
                  key={v}
                  testID={`wh-rotate-keep-${v}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => setKeep(v)}
                  style={{
                    paddingHorizontal: space.md,
                    paddingVertical: 5,
                    borderWidth: 1,
                    borderRadius: radii.pill,
                    borderColor: on ? colors.leaf : colors.divider,
                    backgroundColor: on ? colors.accentTint : colors.paperRaised,
                  }}
                >
                  <Text style={{ color: on ? colors.leafSoft : colors.ink3 }}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: space.md }}>
            <Pressable
              testID="wh-rotate-cancel"
              accessibilityRole="button"
              onPress={() => setRotating(false)}
              style={{ padding: space.sm }}
            >
              <Text style={{ color: colors.ink2 }}>Cancel</Text>
            </Pressable>
            <Pressable
              testID="wh-rotate-go"
              accessibilityRole="button"
              disabled={busy}
              onPress={() =>
                run(
                  () => api.rotateWebhookSecret(address.id, keep),
                  () => {
                    setShown(true);
                    setRotating(false);
                  },
                )
              }
              style={{
                paddingHorizontal: space.lg,
                paddingVertical: space.sm,
                borderRadius: radii.md,
                backgroundColor: colors.leaf,
              }}
            >
              <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold }}>Rotate</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      {error !== null ? (
        <Text testID="wh-error" style={{ color: colors.red }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

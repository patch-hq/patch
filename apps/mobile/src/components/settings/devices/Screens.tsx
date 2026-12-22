import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { View } from 'react-native';
import { api } from '../../../api/rest';
import { friendlyDeviceName } from '../../../lib/labels';
import { space } from '../../../lib/theme';
import { Dot, ErrorLine, Field, SettingsButton, WithSettings } from '../ui';
import { deviceSubtitle } from './DevicesList';
import { Row } from '../../ui/Row';
import { useRouter } from 'expo-router';
import { setScreenToken } from '../../../lib/screenMode';
import { reportFailure } from '../../../lib/dialogs';
import { VoiceTrustRow } from './VoiceTrust';

/**
 * Screens (spec/16 § Screens): displays that show what Patch puts on them. This
 * device can become one: it is added as a screen, keeps that screen's token, and
 * from then on opens onto the display. The account's screens are listed, each
 * revocable.
 */
export function ScreensSection(): React.ReactElement {
  const router = useRouter();
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const becomeScreen = (): void => {
    setBusy(true);
    setError(null);
    api
      .addDevice('screen', name.trim())
      .then((res) => {
        setScreenToken(res.token);
        router.replace('/screen');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <WithSettings testID="screens">
        {(data) => {
          const screens = data.devices.filter((d) => d.surfaceKind === 'screen');
          return screens.length === 0 ? (
            <Row testID="screens-empty" title="None yet" />
          ) : (
            <>
              {screens.map((d) => (
                <React.Fragment key={d.surfaceId}>
                  <Row
                    testID={`screen-${d.surfaceId}`}
                    leading={<Dot on={d.status === 'online'} />}
                    title={friendlyDeviceName(d.surfaceKind, d.label)}
                    subtitle={deviceSubtitle(d)}
                    right={
                      <SettingsButton
                        testID={`screen-revoke-${d.surfaceId}`}
                        label="Revoke"
                        variant="danger"
                        onPress={() => {
                          void api
                            .revoke(d.surfaceId)
                            .then(() => usePreferencesStore.getState().load())
                            .catch((e: Error) => reportFailure('revoke', e));
                        }}
                      />
                    }
                  />
                  <VoiceTrustRow surfaceId={d.surfaceId} />
                </React.Fragment>
              ))}
            </>
          );
        }}
      </WithSettings>
      <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
        <Field
          testID="screen-name"
          placeholder="Name this screen"
          value={name}
          maxLength={60}
          onChangeText={setName}
        />
        {error ? <ErrorLine testID="screen-error" message={error} /> : null}
        <SettingsButton
          testID="screen-become"
          label="Use this device as a screen"
          disabled={busy || name.trim().length === 0}
          onPress={becomeScreen}
        />
      </View>
    </>
  );
}

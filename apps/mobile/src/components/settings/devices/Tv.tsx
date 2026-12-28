import React from 'react';
import { View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useScreenLoad } from '@patch/client';
import { api } from '../../../api/rest';
import { getRoute } from '../../../config';
import { space } from '../../../lib/theme';
import { Dot, ErrorLine, Field, LoadLine, Muted, SettingsButton } from '../ui';
import { tvSetupCommands } from '@patch/wire/device-control';
import { Row } from '../../ui/Row';
import { reportFailure } from '../../../lib/dialogs';

type TvState = Awaited<ReturnType<typeof api.tv>>;

/**
 * TV (spec/16 § TV): each TV with whether it is there, the bedtime, the PIN
 * (write-only) and adding one, which shows the commands that set it up once.
 */
export function TvSection(): React.ReactElement {
  const read = useScreenLoad<TvState>('tv', () => api.tv());
  const tv = read.value ?? null;
  const [error, setError] = React.useState<string | null>(null);
  const [start, setStart] = React.useState('');
  const [end, setEnd] = React.useState('');
  const [pin, setPin] = React.useState('');
  const [name, setName] = React.useState('');
  const [commands, setCommands] = React.useState<string | null>(null);

  const load = (): void => void read.retry();
  // What was last read is what the bedtime fields start from.
  React.useEffect(() => {
    if (!read.value) return;
    setStart(read.value.bedtimeStart);
    setEnd(read.value.bedtimeEnd);
  }, [read.value]);

  const fail = (e: Error): void => setError(e.message);
  const saveBedtime = (): void => {
    setError(null);
    // An end left at the default stays the default.
    const follows = tv?.bedtimeEndIsDefault === true && end === tv.bedtimeEnd;
    api
      .setTvBedtime(start, follows ? null : end)
      .then(load)
      .catch(fail);
  };
  const savePin = (): void => {
    setError(null);
    api
      .setTvPin(pin)
      .then(() => {
        setPin('');
        load();
      })
      .catch(fail);
  };
  const addTv = (): void => {
    setError(null);
    const route = getRoute();
    // A TV reaches the server directly; a phone that only has the relay has no address to give it.
    if (route?.kind !== 'direct') {
      setError(
        'This phone reaches Patch through the relay, so it has no server address to give the TV. Add the TV from the web or desktop app.',
      );
      return;
    }
    api
      .addDevice('tv', name.trim())
      .then((res) => {
        setCommands(
          tvSetupCommands({
            tvAddress: '<tv-ip>:5555',
            apkPath: 'patch-tv.apk',
            server: route.url,
            token: res.token,
          }).join('\n'),
        );
        setName('');
        load();
      })
      .catch(fail);
  };

  return (
    <>
      {tv === null ? (
        <LoadLine
          view={read.view}
          failed={`Could not read the TV settings: ${read.error}`}
          onRetry={load}
        />
      ) : (
        <>
          {tv.tvs.length === 0 ? (
            <Row testID="tv-empty" title="None yet" />
          ) : (
            tv.tvs.map((t) => (
              <Row
                key={t.id}
                testID={`tv-${t.id}`}
                leading={<Dot on={t.online} />}
                title={t.label}
                subtitle={t.online ? 'Online' : 'Offline'}
                right={
                  <SettingsButton
                    testID={`tv-revoke-${t.id}`}
                    label="Revoke"
                    variant="danger"
                    onPress={() => {
                      void api
                        .revoke(t.id)
                        .then(load)
                        .catch((e: Error) => reportFailure('revoke', e));
                    }}
                  />
                }
              />
            ))
          )}
          <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
            <Muted>
              Bedtime: the TV goes to standby at the start and asks for the PIN if woken until the
              end.
            </Muted>
            <Field
              testID="tv-bedtime-start"
              placeholder="22:00"
              value={start}
              onChangeText={setStart}
            />
            <Field testID="tv-bedtime-end" placeholder="08:00" value={end} onChangeText={setEnd} />
            <SettingsButton
              testID="tv-bedtime-save"
              label="Save bedtime"
              disabled={start === tv.bedtimeStart && end === tv.bedtimeEnd}
              onPress={saveBedtime}
            />
            <Muted>
              {tv.pinSet ? 'A PIN is set.' : 'No PIN yet: a locked TV cannot be opened.'}
            </Muted>
            <Field
              testID="tv-pin"
              placeholder="4 to 8 digits"
              value={pin}
              maxLength={8}
              onChangeText={(v) => setPin(v.replace(/\D/g, ''))}
              secureTextEntry
              keyboardType="number-pad"
            />
            <SettingsButton
              testID="tv-pin-save"
              label={tv.pinSet ? 'Change PIN' : 'Set PIN'}
              disabled={pin.length < 4}
              onPress={savePin}
            />
            <Muted testID="tv-status">{tv.problem ?? tv.lockedReason ?? 'Not locked.'}</Muted>
          </View>
        </>
      )}
      <View style={{ gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md }}>
        <Field
          testID="tv-name"
          placeholder="Name this TV"
          value={name}
          maxLength={60}
          onChangeText={setName}
        />
        <SettingsButton
          testID="tv-add"
          label="Add TV"
          disabled={name.trim().length === 0}
          onPress={addTv}
        />
        {commands ? (
          <>
            <Muted>
              Run these on a computer on the TV's network, then choose Connect on the TV. The token
              is shown only now.
            </Muted>
            <Muted testID="tv-setup-commands">{commands}</Muted>
            <SettingsButton
              testID="tv-setup-copy"
              label="Copy commands"
              onPress={() => void Clipboard.setStringAsync(commands)}
            />
          </>
        ) : null}
        {error ? <ErrorLine testID="tv-error" message={error} /> : null}
      </View>
    </>
  );
}

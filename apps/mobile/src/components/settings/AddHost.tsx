// Add a host (spec/11 § Adding a host): the server's install command and a
// single-use pairing code.

import React from 'react';
import { Text, View } from 'react-native';
import { api } from '../../api/rest';
import { fonts, space, typography, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { NoticeRow } from './HostSwitcher';
import { Row } from '../ui/Row';
import { ErrorLine, Muted, SettingsButton } from './ui';

/** The server's refusal, said in words rather than as a code. */
function installCommandProblem(message: string): string {
  if (message.startsWith('nothing_published')) {
    return 'No host build has been published yet.';
  }
  if (message.startsWith('no_build_for_os')) {
    return 'No host build has been published for that operating system yet.';
  }
  if (message.startsWith('no_public_url')) {
    return 'This server has no public address configured.';
  }
  return message;
}

/** Which operating systems the server has actually published a build for. */
function osOptionsFrom(targets: string[]): { value: 'macos' | 'linux'; label: string }[] {
  const out: { value: 'macos' | 'linux'; label: string }[] = [];
  if (targets.some((t) => t.startsWith('darwin-'))) out.push({ value: 'macos', label: 'macOS' });
  if (targets.some((t) => t.startsWith('linux-'))) out.push({ value: 'linux', label: 'Linux' });
  return out;
}

type Loaded<T> =
  | { state: 'loading' }
  | { state: 'ok'; value: T }
  | { state: 'error'; error: string };

/**
 * Add a host: the install command and the single-use pairing code BOTH come
 * from the server — this screen mints nothing and composes no command. Nothing
 * published means nothing to install, and it says so rather than showing a code
 * for a flow whose first step does not exist.
 */
export function AddHost({ onClose }: { onClose: () => void }): React.ReactElement {
  const theme = useTheme();
  const [platforms, setPlatforms] = React.useState<
    Loaded<{ value: 'macos' | 'linux'; label: string }[]>
  >({ state: 'loading' });
  const [command, setCommand] = React.useState<Loaded<string>>({ state: 'loading' });
  const [code, setCode] = React.useState<Loaded<string>>({ state: 'loading' });

  const mintCode = React.useCallback(() => {
    setCode({ state: 'loading' });
    void api
      .hostPairStart()
      .then((r) => setCode({ state: 'ok', value: r.nonce }))
      .catch((e: Error) => setCode({ state: 'error', error: e.message }));
  }, []);

  React.useEffect(() => {
    let live = true;
    void api
      .hostManifest()
      .then((m) => {
        if (!live) return;
        const published = Array.isArray(m.artifacts) ? m.artifacts : [];
        const options = osOptionsFrom(published.map((a) => a.target));
        setPlatforms({ state: 'ok', value: options });
        const chosen = options[0];
        if (!chosen) return;
        mintCode();
        void api
          .hostInstallCommand(chosen.value)
          .then((r) => live && setCommand({ state: 'ok', value: r.command }))
          .catch((e: Error) => live && setCommand({ state: 'error', error: e.message }));
      })
      .catch((e: Error) => live && setPlatforms({ state: 'error', error: e.message }));
    return () => {
      live = false;
    };
  }, [mintCode]);

  // Codes last five minutes; re-mint just before that while one is on screen.
  const showingCode = platforms.state === 'ok' && platforms.value.length > 0;
  React.useEffect(() => {
    if (!showingCode) return;
    const timer = setInterval(mintCode, 4.5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [showingCode, mintCode]);

  const nothingPublished =
    platforms.state === 'error' || (platforms.state === 'ok' && platforms.value.length === 0);

  return (
    <SettingsSection title="Add a host" testID="add-host-panel">
      {platforms.state === 'loading' ? <NoticeRow text="…" /> : null}
      {nothingPublished ? (
        <NoticeRow testID="add-host-error" text="No host build has been published yet" />
      ) : null}
      {platforms.state === 'ok' && platforms.value.length > 0 ? (
        <>
          <Row
            title="Run on the new host"
            subtitle={`Builds: ${platforms.value.map((o) => o.label).join(', ')}`}
            subtitleTestID="add-host-platforms"
            stack
          >
            {command.state === 'ok' ? (
              <Text
                testID="add-host-command"
                selectable
                style={{ ...typography.code, color: theme.ink, marginTop: space.sm }}
              >
                {command.value}
              </Text>
            ) : command.state === 'error' ? (
              <ErrorLine
                testID="add-host-command-error"
                message={installCommandProblem(command.error)}
              />
            ) : (
              <Muted>…</Muted>
            )}
          </Row>
          <Row
            title="Pairing code"
            right={
              code.state === 'ok' ? (
                <Text
                  testID="pairing-code"
                  selectable
                  style={{
                    fontFamily: fonts.bodyMedium,
                    fontSize: 20,
                    letterSpacing: 2,
                    color: theme.ink,
                  }}
                >
                  {code.value}
                </Text>
              ) : code.state === 'loading' ? (
                <Muted testID="pairing-code-loading">Issuing…</Muted>
              ) : null
            }
          >
            {code.state === 'error' ? (
              <ErrorLine
                testID="pairing-code-error"
                message={`Couldn’t issue a pairing code: ${code.error}`}
                onRetry={mintCode}
              />
            ) : null}
          </Row>
        </>
      ) : null}
      <View
        style={{
          padding: space.md,
          flexDirection: 'row',
          justifyContent: 'flex-end',
          borderTopWidth: 1,
          borderColor: theme.lineSoft,
        }}
      >
        <SettingsButton testID="add-host-close" label="Close" variant="quiet" onPress={onClose} />
      </View>
    </SettingsSection>
  );
}

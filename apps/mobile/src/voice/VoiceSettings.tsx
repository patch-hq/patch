// Patch Voice's Settings (spec/07 § Voice-only app → What it shows; design/voice-only-app/settings.html):
// the phone app's own Updates section — status with Check now,
// Last checked, This phone — and the server it uses, with Sign out.

import React from 'react';
import { useRouter } from 'expo-router';
import { routeLabel } from '../config';
import { signOutQuestion } from '../lib/accountData';
import { deactivateThisDevice } from '../lib/signOut';
import { SettingsSection } from '../components/SettingsSection';
import { UpdatesStatus } from '../components/settings/VersionSection';
import { SettingsPage } from '../components/settings/SettingsPage';
import { GroupLabel, SettingsButton } from '../components/settings/ui';
import { Row } from '../components/ui/Row';
import { unpairedRoute } from '../lib/appVariant';
import { confirmDestructive, reportFailure } from '../lib/dialogs';

export function VoiceSettings(): React.ReactElement {
  const router = useRouter();
  const signOut = async (): Promise<void> => {
    const failure = await deactivateThisDevice();
    router.replace(unpairedRoute());
    if (failure !== null) reportFailure('revoke', failure);
  };
  return (
    <SettingsPage title="Settings" testID="voice-settings">
      <GroupLabel>Updates</GroupLabel>
      <UpdatesStatus voiceOnly />
      <SettingsSection title="Account" testID="voice-settings-account">
        <Row
          title="Server"
          subtitle={routeLabel()}
          subtitleTestID="voice-server"
          right={
            <SettingsButton
              testID="voice-sign-out"
              label="Sign out"
              variant="danger"
              onPress={() =>
                void signOutQuestion(
                  'It is removed from your account and has to be set up again to be used.',
                ).then((message) =>
                  confirmDestructive({
                    title: 'Sign out of Patch Voice?',
                    message,
                    action: 'Sign out',
                    onConfirm: () => void signOut(),
                  }),
                )
              }
            />
          }
        />
      </SettingsSection>
    </SettingsPage>
  );
}

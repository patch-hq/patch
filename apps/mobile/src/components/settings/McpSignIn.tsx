// Signing in to a remote MCP server by OAuth. The server runs it and holds the tokens, so one
// sign-in serves every host that lists the same address; this phone only opens the browser page.

import { usePreferencesStore } from '@patch/client';
import React from 'react';
import { Linking, View } from 'react-native';
import { api } from '../../api/rest';
import { space } from '../../lib/theme';
import { problemText, writeShared } from '@patch/client';
import { ErrorLine, Muted, SettingsButton } from './ui';

const LOOK_EVERY_MS = 2000;

export function McpSignIn({ url }: { url: string }): React.ReactElement {
  const held = usePreferencesStore((s) => s.shared?.secrets.mcpOAuth)?.find((x) => x.url === url);
  // `looks` counts polls so each one re-runs the effect, even for the same sign-in.
  const [waiting, setWaiting] = React.useState<{ id: string; looks: number } | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (waiting === null) return;
    let live = true;
    const timer = setTimeout(() => {
      api.mcpOAuthStatus(waiting.id).then(
        (res) => {
          if (!live) return;
          if (res.status === 'waiting') setWaiting({ id: waiting.id, looks: waiting.looks + 1 });
          else {
            if (res.status === 'failed') setError(res.message);
            setWaiting(null);
          }
        },
        (e: unknown) => {
          if (!live) return;
          setError(problemText(e));
          setWaiting(null);
        },
      );
    }, LOOK_EVERY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting]);

  const start = async (): Promise<void> => {
    setError(null);
    try {
      const started = await api.mcpOAuthStart(url);
      await Linking.openURL(started.url);
      setWaiting({ id: started.signInId, looks: 0 });
    } catch (e) {
      setError(problemText(e));
    }
  };

  return (
    <View style={{ gap: space.xs, alignItems: 'flex-end' }}>
      {error ? <ErrorLine testID="mcp-signin-error" message={error} /> : null}
      {held ? (
        <Muted testID="mcp-signin-state">
          {held.error ? 'Sign-in needs renewing' : 'Signed in'}
        </Muted>
      ) : waiting !== null ? (
        <Muted testID="mcp-signin-waiting">Waiting for the browser</Muted>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {held ? (
          <SettingsButton
            testID="mcp-signout"
            label="Sign out"
            variant="ghost"
            onPress={() => void writeShared('sign out', () => api.mcpOAuthSignOut(url))}
          />
        ) : null}
        {!held || held.error ? (
          <SettingsButton
            testID="mcp-signin"
            label={held ? 'Sign in again' : 'Sign in'}
            variant="quiet"
            disabled={waiting !== null}
            onPress={() => void start()}
          />
        ) : null}
      </View>
    </View>
  );
}

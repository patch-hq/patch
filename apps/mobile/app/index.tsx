// Auth gate. If we have a credential, jump to the tab navigator. Otherwise
// show the pairing screen.

import React from 'react';
import { Redirect } from 'expo-router';
import { getRoute } from '../src/config';
import { loadCredential } from '../src/lib/credential';
import { getScreenToken } from '../src/lib/screenMode';

export default function Index(): React.ReactElement {
  const hasCred = loadCredential() !== null && getRoute() !== null;
  // A device set up as a screen opens straight onto its display (spec/16 § Screens).
  if (hasCred && getScreenToken() !== null) return <Redirect href="/screen" />;
  return <Redirect href={hasCred ? '/(tabs)/chats' : '/pair'} />;
}

// What the server saw of the device asking to sign in — when, where (the place its
// address is in), which network, whether it is known — so the person
// approving can judge whether it is really them. Shown on the dark sheet.

import React from 'react';
import { Text, View } from 'react-native';
import { signInFacts, signInPlaceName, type SignInContext } from '@patch/wire';
import { fixed, fonts, space, textMin } from '../lib/theme';

export function SignInContextPanel({
  context,
  now,
}: {
  context: SignInContext | undefined;
  now: number;
}): React.ReactElement {
  if (context === undefined) {
    return (
      <Text testID="signin-context-loading" style={{ color: fixed.onShade2, marginTop: space.sm }}>
        Loading where this came from…
      </Text>
    );
  }
  const place = context.place;
  return (
    <View testID="signin-context" style={{ marginTop: space.md }}>
      {place !== null ? (
        <>
          <Text
            testID="signin-place"
            style={{ color: fixed.onShade, fontFamily: fonts.bodyBold, marginTop: space.sm }}
          >
            {signInPlaceName(place)}
          </Text>
          <Text style={{ color: fixed.onShade2, fontSize: textMin }}>
            Approximate, from the address
          </Text>
        </>
      ) : (
        <Text testID="signin-place-note" style={{ color: fixed.onShade2 }}>
          {context.placeNote}
        </Text>
      )}
      <View style={{ marginTop: space.sm }}>
        {signInFacts(context, now).map((f) => (
          <View key={f.label} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ color: fixed.onShade2, fontSize: textMin }}>{f.label}</Text>
            <Text
              style={{ color: fixed.onShade, fontSize: textMin, flexShrink: 1, textAlign: 'right' }}
            >
              {f.value}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

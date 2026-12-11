// What the server saw of the device asking to sign in — when, where (a map of
// where its address is), which network, whether it is known — so the person
// approving can judge whether it is really them. Shown on the dark sheet.

import React, { useState } from 'react';
import { Image, Text, View } from 'react-native';
import { signInFacts, signInMapGrid, signInPlaceName, type SignInContext } from '@patch/wire';
import { fixed, fonts, radii, space, textMin } from '../lib/theme';

const MAP_HEIGHT = 132;

export function SignInContextPanel({
  context,
  now,
}: {
  context: SignInContext | undefined;
  now: number;
}): React.ReactElement {
  const [width, setWidth] = useState(0);
  if (context === undefined) {
    return (
      <Text testID="signin-context-loading" style={{ color: fixed.onShade2, marginTop: space.sm }}>
        Loading where this came from…
      </Text>
    );
  }
  const place = context.place;
  const grid = place === null ? null : signInMapGrid(place.latitude, place.longitude);
  return (
    <View testID="signin-context" style={{ marginTop: space.md }}>
      {place !== null && grid !== null ? (
        <>
          <View
            testID="signin-map"
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            style={{
              height: MAP_HEIGHT,
              overflow: 'hidden',
              borderRadius: radii.md,
              backgroundColor: fixed.onShade2,
            }}
          >
            {width > 0 ? (
              <View
                style={{
                  position: 'absolute',
                  width: grid.size,
                  height: grid.size,
                  left: width / 2 - grid.pointX,
                  top: MAP_HEIGHT / 2 - grid.pointY,
                }}
              >
                {grid.tiles.map((t) => (
                  <Image
                    key={t.url}
                    source={{ uri: t.url }}
                    style={{
                      position: 'absolute',
                      left: t.left,
                      top: t.top,
                      width: 256,
                      height: 256,
                    }}
                  />
                ))}
              </View>
            ) : null}
            <View
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                marginLeft: -7,
                marginTop: -7,
                width: 14,
                height: 14,
                borderRadius: 7,
                backgroundColor: fixed.mapPin,
                borderWidth: 2,
                borderColor: fixed.mapPinRing,
              }}
            />
            <Text
              style={{
                position: 'absolute',
                right: 4,
                bottom: 2,
                fontSize: textMin,
                color: fixed.mapCreditText,
                backgroundColor: fixed.mapCreditGround,
                paddingHorizontal: 3,
              }}
            >
              © OpenStreetMap contributors
            </Text>
          </View>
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

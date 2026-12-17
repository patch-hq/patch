// Before Patch Voice is set up (spec/07 § Voice-only app → What it shows;
// design/voice-only-app/first-run.html): its name, the three steps that set it up
// from Patch, and Scan a code (the pairing screen's scanner, app/pair.tsx).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { radii, space, textMin, useTheme, fonts } from '../lib/theme';

export const FIRST_RUN_STEPS = [
  'Open Patch on this phone',
  'Settings → Voice calls → Voice-only app',
  'Tap Set up on this phone',
] as const;

export function VoiceFirstRun(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <View testID="voice-first-run" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          gap: space.xl - 2,
          paddingHorizontal: space.xl + 4,
          paddingBottom: space.xl,
        }}
      >
        <View
          style={{
            width: 72,
            height: 72,
            borderRadius: radii.pill,
            backgroundColor: colors.leaf,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: colors.onAccent, fontFamily: fonts.brand, fontSize: 36 }}>p</Text>
        </View>
        <Text style={{ color: colors.ink, fontFamily: fonts.display, fontSize: 34 }}>
          Patch Voice
        </Text>
        <View style={{ gap: space.md + 2 }}>
          {FIRST_RUN_STEPS.map((step, i) => (
            <View
              key={step}
              style={{ flexDirection: 'row', gap: space.md + 2, alignItems: 'center' }}
            >
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.divider,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ color: colors.ink3, fontFamily: fonts.body, fontSize: textMin }}>
                  {i + 1}
                </Text>
              </View>
              <Text style={{ flex: 1, color: colors.ink2, fontFamily: fonts.body, fontSize: 16 }}>
                {step}
              </Text>
            </View>
          ))}
        </View>
      </View>
      <View style={{ paddingHorizontal: space.xl, paddingBottom: space.xl, gap: space.md }}>
        <Text
          testID="voice-scan-note"
          style={{ color: colors.ink3, fontFamily: fonts.body, fontSize: textMin }}
        >
          Scan a code needs a code made for Patch Voice’s address.
        </Text>
        <Pressable
          testID="voice-scan"
          onPress={() => router.push('/pair')}
          accessibilityRole="button"
          style={{
            backgroundColor: colors.leaf,
            borderRadius: radii.lg,
            padding: space.lg,
            alignItems: 'center',
          }}
        >
          <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold, fontSize: 16 }}>
            Scan a code
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

// QR pairing screen. Scans a QR shown on an existing linked surface
// (CLI / web / desktop). The QR encodes the canonical `patch-pair://` URI
// (spec/05-surfaces.md § Canonical QR payload) — NOT JSON — which says WHERE the
// server is: its address, or the relay it is reached through. The app has no
// server built in; the code is how it learns of one, and the route it names is
// kept once pairing has worked. We generate this device's Ed25519 keypair locally (getOrCreateDeviceKeypair)
// and POST the nonce + the real device public key to /api/auth/pair/complete;
// the server returns a JWT we persist via MMKV. The private key never leaves
// the device.
//
// First run opens on a welcome screen (spec/15-design-mobile.md § First run):
// what Patch is, the two steps, `Scan code` and `Share the link`. The camera
// opens only from Scan code; its sheet says where the code is and offers a
// pasted code instead.
//
// For tests / dev, also accepts a `?credential=<jwt>` deep link via
// expo-linking (handled in bootstrap.ts on first launch).
//
// NO FALLBACK: any error from pairComplete is surfaced to the user. We
// don't accept arbitrary opaque tokens.

import React from 'react';
import { Alert, BackHandler, Pressable, Share, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import { api } from '../src/api/rest';
import { bootstrap, teardown } from '../src/lib/bootstrap';
import { useUiStore } from '../src/stores/uiStore';
import { saveCredential } from '../src/lib/credential';
import { getOrCreateDeviceKeypair } from '../src/lib/deviceKey';
import { parsePairingUri } from '@patch/wire';
import { clearRoute, getRoute, setRoute } from '../src/config';
import { usePresenceStore } from '../src/stores/presenceStore';
import { fixed, fonts, radii, space, textMin, useTheme } from '../src/lib/theme';
import { pointUpdatesAtServer } from '../src/lib/updateSource';
import { deviceIdentity } from '../src/lib/deviceIdentity';

const SITE_URL = 'https://patchhq.dev';

export default function Pair(): React.ReactElement {
  const [perm, requestPerm] = useCameraPermissions();
  const colors = useTheme();
  // Why the server refused us, when it did. Null on an ordinary first pairing.
  const authRejected = usePresenceStore((s) => s.authRejected);
  const [pasted, setPasted] = React.useState('');
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // The welcome screen comes first; the camera opens only from Scan code.
  const [scanner, setScanner] = React.useState(false);
  const [pasteOpen, setPasteOpen] = React.useState(false);

  React.useEffect(() => {
    if (!scanner) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setScanner(false);
      setPasteOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [scanner]);

  const shareLink = (): void => {
    Share.share({ message: SITE_URL }).catch((e: Error) => {
      Alert.alert('Could not share', e.message);
    });
  };

  // The server REFUSED the credential this device held (spec/10 § Surface).
  // Arriving at pairing with no explanation reads as the app losing its place;
  // saying what happened makes "link this device again" an instruction rather
  // than a guess.
  const signedOut = authRejected ? (
    <Text
      testID="pair-signed-out"
      style={{ color: colors.amber, fontFamily: fonts.bodyBold, marginBottom: space.sm }}
    >
      This device was signed out ({authRejected}). Link it again to carry on.
    </Text>
  ) : null;

  // The camera reports a code several times per frame, before React has
  // re-rendered, so the guard has to be a ref: state would still read false.
  const scanning = React.useRef(false);
  const onScan = async (raw: string): Promise<void> => {
    if (scanning.current) return;
    scanning.current = true;
    try {
      // The QR carries the pairing nonce in a `patch-pair://` URI. The new
      // surface generates its OWN device keypair locally (spec/10-auth.md §
      // Surface linking) and sends only the public key — the private seed never
      // leaves the device.
      const code = parsePairingUri(raw);
      const { publicKey: devicePublicKey } = getOrCreateDeviceKeypair();
      const { deviceId, deviceName } = deviceIdentity();
      // Aim at the server the code names for the pairing call itself, and put
      // the old aim back if it does not work out.
      const before = getRoute();
      setRoute(
        code.relay
          ? { kind: 'relay', relay: code.relay }
          : { kind: 'direct', url: code.server as string },
      );
      try {
        const res = await api.pairComplete({
          nonce: code.nonce,
          devicePublicKey,
          clientType: 'surface-mobile',
          deviceId,
          label: deviceName,
        });
        saveCredential(res.credential);
        // Updates come from this server from the next launch (updateSource.ts).
        pointUpdatesAtServer();
      } catch (e) {
        if (before) setRoute(before);
        else clearRoute();
        throw e;
      }
      teardown();
      useUiStore.getState().setDiagnosticsOpen(false);
      useUiStore.getState().closeDiagnosticsBlocking();
      void bootstrap().catch((e: Error) =>
        useUiStore.getState().pushError(`Connection setup failed: ${e.message}`),
      );
      router.replace('/(tabs)/chats');
    } catch (e) {
      Alert.alert('Pairing failed', (e as Error).message);
      scanning.current = false;
    }
  };

  // A code can be pasted instead of scanned: a phone with no camera access, or
  // whose server printed the code in a terminal, still gets in.
  const pasteCode = (
    <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md }}>
      <TextInput
        testID="pair-code-input"
        value={pasted}
        onChangeText={setPasted}
        placeholder="patch-pair://…"
        placeholderTextColor={colors.ink}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          flex: 1,
          color: colors.ink,
          backgroundColor: colors.paper,
          borderRadius: radii.md,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
        }}
      />
      <Pressable
        testID="pair-code-submit"
        onPress={() => {
          void onScan(pasted.trim());
        }}
        style={{
          backgroundColor: colors.leaf,
          paddingHorizontal: space.lg,
          justifyContent: 'center',
          borderRadius: radii.md,
        }}
      >
        <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyMedium }}>Pair</Text>
      </Pressable>
    </View>
  );

  if (!scanner) {
    const steps: Array<[string, string]> = [
      ['Install Patch on your computer', 'patchhq.dev'],
      ['Pair this phone', 'Scan the code your computer shows'],
    ];
    return (
      <View testID="pair-welcome" style={{ flex: 1, backgroundColor: colors.paper }}>
        <View
          style={{ flex: 1, padding: space.xl, paddingTop: space.xxxl + space.xl, gap: space.lg }}
        >
          <View
            style={{
              width: 56,
              height: 56,
              borderRadius: radii.pill,
              backgroundColor: colors.leafSoft,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ color: colors.onAccent, fontFamily: fonts.brand, fontSize: 36 }}>p</Text>
          </View>
          <Text style={{ color: colors.ink, fontFamily: fonts.display, fontSize: 34 }}>Patch</Text>
          <Text style={{ color: colors.ink2, fontFamily: fonts.body, fontSize: 17 }}>
            AI agents that run on your computer. Follow and answer them from here.
          </Text>
          {signedOut}
          <View style={{ gap: space.lg, marginTop: space.md }}>
            {steps.map(([title, detail], i) => (
              <View key={title} style={{ flexDirection: 'row', gap: space.md }}>
                <View
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: radii.pill,
                    backgroundColor: colors.accentTint,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text
                    style={{
                      color: colors.leafSoft,
                      fontFamily: fonts.bodyBold,
                      fontSize: textMin,
                    }}
                  >
                    {i + 1}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.ink, fontFamily: fonts.bodyBold, fontSize: 16 }}>
                    {title}
                  </Text>
                  <Text style={{ color: colors.ink3, fontFamily: fonts.body, fontSize: textMin }}>
                    {detail}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </View>
        <View
          style={{
            paddingHorizontal: space.xl,
            paddingTop: space.lg,
            paddingBottom: space.xl + insets.bottom,
            gap: space.sm,
          }}
        >
          <Pressable
            testID="pair-scan"
            onPress={() => setScanner(true)}
            style={{
              backgroundColor: colors.leaf,
              borderRadius: radii.lg,
              padding: space.lg,
              alignItems: 'center',
            }}
          >
            <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyBold, fontSize: 16 }}>
              Scan code
            </Text>
          </Pressable>
          <Pressable
            testID="pair-share"
            onPress={shareLink}
            style={{ padding: space.md, alignItems: 'center' }}
          >
            <Text style={{ color: colors.ink3, fontFamily: fonts.body, fontSize: 15 }}>
              Share the link
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!perm) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.paper }} testID="pair-permission-loading" />
    );
  }
  if (!perm.granted) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.paper,
          alignItems: 'center',
          justifyContent: 'center',
          padding: space.xl,
          paddingBottom: space.xl + insets.bottom,
        }}
      >
        {signedOut}
        <Text style={{ color: colors.ink, fontSize: 18, marginBottom: space.lg }}>
          Camera permission needed
        </Text>
        <Pressable
          onPress={() => {
            void requestPerm();
          }}
          style={{
            backgroundColor: colors.leaf,
            paddingHorizontal: space.lg,
            paddingVertical: space.md,
            borderRadius: radii.md,
          }}
        >
          <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyMedium }}>
            Grant camera access
          </Text>
        </Pressable>
        <View style={{ alignSelf: 'stretch' }}>{pasteCode}</View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: fixed.camera }}>
      <CameraView
        style={{ flex: 1 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(r) => {
          void onScan(r.data);
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          testID="pair-frame"
          style={{
            width: 230,
            height: 230,
            borderWidth: 3,
            borderColor: fixed.onShade,
            borderRadius: 22,
          }}
        />
      </View>
      <View
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          paddingTop: space.xl,
          paddingHorizontal: space.xl,
          paddingBottom: space.xl + insets.bottom,
          backgroundColor: colors.paperRaised,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
        }}
      >
        {signedOut}
        <Text style={{ color: colors.ink, fontFamily: fonts.bodyBold, fontSize: 15 }}>
          On your computer
        </Text>
        <Text style={{ color: colors.ink2, fontFamily: fonts.body, fontSize: 15, marginTop: 4 }}>
          Settings → Linked devices → Link a device
        </Text>
        {pasteOpen ? (
          pasteCode
        ) : (
          <Pressable
            testID="pair-paste-open"
            onPress={() => setPasteOpen(true)}
            style={{ padding: space.md, alignItems: 'center', marginTop: space.sm }}
          >
            <Text style={{ color: colors.ink3, fontFamily: fonts.body, fontSize: 15 }}>
              Paste a code instead
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

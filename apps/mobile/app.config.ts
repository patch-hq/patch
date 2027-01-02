// Expo dynamic config. Replaces app.json so we can:
// - Wire the phone's calls and native incoming calls (plugins/withConnectionService).
// - Declare both platforms. Android is built locally/CI as an APK; iOS is
//   prebuilt in CI and shipped through TestFlight (spec/15 § iOS, docs/ios.md).
//
// NO FALLBACK on FCM: google-services.json must be present for `expo
// prebuild` to wire FCM. We deliberately reference it here so a missing
// file fails the build loudly (per spec/09 push channel rules).

import { dirname, join } from 'node:path';
import type { ExpoConfig } from 'expo/config';

/**
 * The app's faces, embedded in the binary by the expo-font config plugin so
 * they are native from the first frame (spec/15 § Display font). Each entry is
 * one file from an @expo-google-fonts package; Android names the family after
 * the file (`Inter_400Regular`), iOS by the font's PostScript name (theme.ts).
 */
const fontFile = (pkg: string, file: string): string =>
  join(dirname(require.resolve(`@expo-google-fonts/${pkg}/package.json`)), `${file}.ttf`);
const APP_FONTS = [
  fontFile('fraunces', 'Fraunces_400Regular_Italic'),
  fontFile('fraunces', 'Fraunces_500Medium'),
  fontFile('fraunces', 'Fraunces_500Medium_Italic'),
  fontFile('inter', 'Inter_400Regular'),
  fontFile('inter', 'Inter_500Medium'),
  fontFile('inter', 'Inter_600SemiBold'),
  fontFile('jetbrains-mono', 'JetBrainsMono_400Regular'),
];

const EAS_PROJECT_ID = '07ef948a-199a-4689-ad8b-24d6b87300c4';

const config: ExpoConfig = {
  name: 'Patch',
  slug: 'patch',
  version: '0.3.41',
  icon: './assets/icon.png',
  orientation: 'portrait',
  scheme: 'patch',
  userInterfaceStyle: 'automatic',
  platforms: ['android', 'ios'],
  // OTA updates (spec/11 § Mobile updates). JS-only changes ship as a signed
  // update the phone fetches from its own server, without a new APK. `runtimeVersion` is the compatibility key: an update is
  // only delivered to a build whose runtime matches, so a native change (bump
  // this literal) correctly forces a fresh APK instead of a broken OTA.
  //
  // PINNED LITERAL, deliberately NOT `{ policy: 'appVersion' }`. With the
  // `appVersion` policy the runtime is derived from the app version — and
  // eas.json sets `appVersionSource: 'remote'` while the APK is built locally via
  // gradle (`pnpm build:android`, not `eas build`). That split let the runtime
  // `eas update` publishes under drift from the `0.1.0` baked into the installed
  // APK, and a runtime mismatch makes EAS SILENTLY withhold the update — the app
  // checks, finds "nothing available", and keeps running old JS. A fixed string
  // makes both the APK's baked runtime and every `eas update` publish exactly
  // the same string, so OTAs are actually delivered. Keep this in lockstep
  // with `version` above; bump both together when a native change needs a
  // fresh APK.
  //
  // Bumped to 0.1.1 for the share-sheet intent-filter + PatchShare native
  // module (plugins/withShareIntent.js): the new JS calls that module
  // unconditionally at bootstrap (src/lib/nativeShare.ts, NO FALLBACK), so it
  // must never reach a phone still running the 0.1.0 APK via OTA.
  //
  // Bumped to 0.1.2 for react-native-webview (the host terminal, spec/15 § Host
  // files and terminal): its native view is not in a 0.1.1 APK, so the JS that
  // draws it must not reach one by OTA.
  //
  // Bumped to 0.1.3 for PatchPaste (plugins/withImagePaste.js): the composer
  // asks that module to take image paste / keyboard image insertion and throws
  // when it is missing (NO FALLBACK), so this JS must not reach a 0.1.2 APK.
  //
  // Bumped to 0.1.4 for PatchCrash (plugins/withCrashCapture.js): startup asks
  // that module for the last native crash and throws when it is missing (NO
  // FALLBACK), so this JS must not reach a 0.1.3 APK.
  //
  // Bumped to 0.1.5 for headset routing in VoiceAudioService (communication mode
  // + setCommunicationDevice): native, so it needs a fresh APK.
  //
  // Bumped to 0.1.6 for updates from the phone's own server (spec/11 § Mobile
  // updates): code signing, the runtime update-URL override, and installing a
  // downloaded APK (expo-intent-launcher, REQUEST_INSTALL_PACKAGES).
  //
  // Bumped to 0.1.7 for the native Android theme: AppTheme is DayNight with
  // night-qualified window/status-bar colours, re-applied by MainActivity on a
  // scheme switch (uiMode is handled in-process). Native, so it needs a fresh APK.
  //
  // Bumped to 0.1.8 for PatchSpeech (the phone's own recogniser for dictation)
  // and the mic tap that feeds it: the phone engine throws when the module is
  // missing (NO FALLBACK), so this JS must not reach a 0.1.7 APK.
  //
  // Bumped to 0.1.9 for expo-speech (read-aloud on assistant messages and the
  // read-everything mode): its native module is not in a 0.1.8 APK, so the JS
  // that calls it must not reach one by OTA.
  //
  // Bumped to 0.2.0 for capture-this-screen (react-native-view-shot photographs
  // the window, expo-sensors feeds the shake that triggers it): neither native
  // module is in a 0.1.9 APK, so the JS that calls them must not reach one by OTA.
  //
  // Bumped to 0.2.1 for pausing a call (spec/07 § Pause) and calls answered on
  // their own: the voice service's start/update take new arguments (paused,
  // transient focus) and report headphones coming and going, so this JS must
  // not reach a 0.2.0 APK.
  //
  // Bumped to 0.2.2 for direct calls on the phone (its own recogniser, voices
  // and Smart Turn through onnxruntime-android), the faster Smart Turn feature
  // step, and the call log's audio-focus and device events: all native, so this
  // JS must not reach a 0.2.1 APK.
  // 0.2.3: expo-task-manager, for the silent handover push (spec/05 § Handover).
  //
  // Bumped to 0.2.4: a voice agent call's audio session (socket, microphone,
  // heartbeat echo, playback) and the call's clock moved into the native voice
  // service, so the call keeps going with the phone locked; and the call's sounds
  // play natively (PatchCallSounds). This JS needs those native methods, so it
  // must not reach a 0.2.3 APK.
  //
  // 0.2.6: the call's sounds play with the call's own audio usage, so they follow
  // its route to a Bluetooth headset; a native change, so this JS must not reach a
  // 0.2.5 APK.
  //
  // 0.2.7: the home-screen call widget (plugins/withCallWidget.js) and the Call
  // launcher shortcut are native, so the patch://call link that they fire must
  // not be expected by a 0.2.6 APK.
  //
  // 0.2.8: PatchMediaKey (plugins/withPhoneControl.js) — the experimental phone
  // control calls that module and throws when it is missing, so this JS must not
  // reach a 0.2.7 APK.
  //
  // 0.2.9: expo-keep-awake — the screen mode (app/screen.tsx) keeps the display on and
  // throws when the module is missing, so this JS must not reach a 0.2.8 APK.
  //
  // 0.2.10: expo-application and expo-device — pairing sends the phone's
  // app-scoped id and its own name, and throws when the modules are missing, so
  // this JS must not reach a 0.2.9 APK.
  //
  // 0.2.11: expo-screen-orientation — a screen follows the sensor over the
  // manifest's portrait (app/screen.tsx) and throws when the module is missing,
  // so this JS must not reach a 0.2.10 APK.
  //
  // 0.2.12: the call notification is a CallStyle ongoing call and the voice
  // service's JS bridge takes the chat's title and the call's start; this JS
  // must not reach a 0.2.11 APK. 0.2.6 (same runtime: the JS bridge is
  // unchanged) gates CallStyle on Android 12+ and restores the minSdk.
  //
  // 0.2.13: read aloud plays the host's AI voice through an expo-video media
  // session (notification and lock-screen controls); its native module is not
  // in a 0.2.12 APK, so this JS must not reach one by OTA.
  //
  // 0.2.14: the call notification asks to be a Live Update (pinned and expanded
  // at the top of the lock screen) and declares POST_PROMOTED_NOTIFICATIONS; a
  // manifest and native change, so it needs a fresh APK.
  //
  // 0.2.15: the call notification does not pop up over the app while the app
  // is open (a native change to the voice service), so it needs a fresh APK.
  //
  // 0.2.16: each call is a Core-Telecom VoIP call (TelecomCall.kt, a new native
  // dependency), so Android does the call's audio; it needs a fresh APK.
  //
  // 0.2.17: a call held for another call comes back by itself when that call
  // ends, and the notification reads On hold (TelecomCall.kt, CallNotificationText.kt).
  //
  // 0.2.18: a reply's audio gathers a short lead-in before it plays from an
  // empty track, so a late chunk does not leave a gap (PcmPlayer.kt, PlaybackLeadIn.kt).
  //
  // 0.2.19: the status-bar ready chip (plugins/withReadyChip.js) — the JS calls
  // PatchReadyChip and throws when it is missing, so it must not reach a 0.2.18 APK.
  //
  // 0.2.20: Android's own voice speaks on the call stream, so a direct call's
  // reply reaches a headset held as the communication device (PatchDirectCallModule.kt).
  //
  // 0.2.21: core-telecom 1.1.0; a call starts on the speaker (or Android's
  // headset choice) and reports when its route settles (TelecomCall.kt,
  // PatchVoiceAudioServiceModule.kt routeSettled), which the JS awaits.
  //
  // 0.2.22: a call starts where Android puts a phone call (earpiece, or a
  // headset) instead of the speaker; a speakerphone button (earpiece ⇄ speaker
  // via Core-Telecom); call sounds pinned to the call's route until it is
  // reported, and the microphone opens only once it is (TelecomCall.kt,
  // PatchCallSoundsModule.kt, VoiceAudioService.kt `route:` events).
  //
  // 0.2.23: Android auto-backup is off (`android.allowBackup`), so a restore
  // cannot bring back a Firebase token that is already dead; the push token the
  // phone mints is its own.
  //
  // 0.3.0: Expo SDK 58 / React Native 0.88 (New Architecture only, Kotlin 2.2,
  // Gradle 9, targetSdk 36, edge-to-edge): a new native base, so this JS must not
  // reach a 0.2.x APK.
  //
  // 0.3.1: PatchPaste waits for the composer's view to mount (it attaches before
  // Fabric has created it) and has a `detach` the JS now calls, and expo-updates
  // reloads into a downloaded update even when the launch found none
  // (patches/expo-updates@58.0.23.patch): both native, so this JS must not reach
  // a 0.3.0 APK.
  //
  // 0.3.2: the fonts are embedded in the binary (expo-font plugin, APP_FONTS)
  // instead of registered by JS after launch, and the JS no longer loads them:
  // on a 0.3.1 APK this JS would name faces that do not exist.
  // Also in 0.3.2: PatchDirectCallModule streams reply audio (openPcmStream/appendPcm/
  // finishPcmStream) and runs Silero VAD (loadSileroVad/vadProbability/vadReset);
  // a direct call calls them, so this JS must not reach a 0.3.1 APK.
  // Bumped to 0.3.3 for PatchHomeWidgets (the Unread home-screen widget): the ready
  // surfaces call setUnread on every change (src/lib/ready/readyWidget.ts, NO
  // FALLBACK), so this JS must not reach a 0.3.2 APK.
  // 0.3.4: a call holds a headless JS task for its life
  // (PatchVoiceAudioServiceModule.kt holdJsAwake), so JS timers keep firing with
  // the phone locked; index.ts registers the task, so this JS needs that APK.
  //
  // 0.3.5: PatchCrash's takeLastCrash becomes takeLastExit and also reports a
  // deliberate stop (force stop, install), which the JS logs instead of filing
  // as an unexpected exit; the JS calls the new name, so it must not reach a
  // 0.3.4 APK.
  //
  // 0.3.6: the developer log (plugins/withDeveloperLog.js): the JS calls PatchLog
  // and throws when it is missing, so it must not reach a 0.3.5 APK.
  //
  // 0.3.7: the question sound (res/raw/patch_question.wav) and its channel: the
  // sound is baked into the APK, so the JS that creates the channel must not
  // reach a 0.3.6 APK.
  //
  // 0.3.8: Patch Voice, the voice-only app, as a second Gradle product flavour:
  // the project's tasks, outputs and manifest changed shape, and the JS that showed
  // the voice-only screens read the application id, so it must not reach a 0.3.7 APK.
  //
  // 0.3.9: the call's audio is Telecom's alone (the voice service no longer routes
  // or takes focus), the JS reads the call's outputs from a new bridge event and
  // method, and minSdk is 29 (Android 10, matching Chrome); it must not reach a
  // 0.3.8 APK.
  //
  // 0.3.10: the microphone takes audio focus per start, and a direct call starts
  // it without (Telecom owns the call's focus); PatchVoiceMic.start takes that
  // flag, so this JS must not reach a 0.3.9 APK. PatchVoiceAudioService.selectOutput
  // settles on Android's answer to the route change (it rejected nothing before).
  //
  // 0.3.11: a call starts on the speaker and follows the proximity sensor (new
  // CallProximity in the native call code); no JS depends on it, but the native
  // code changed.
  //
  // 0.3.12: PatchCallSounds.setVolume (the call sound volume setting); this JS
  // calls it, so it must not reach a 0.3.11 APK.
  //
  // 0.3.13: an agent's call rings natively (push receiver, ringing screen, incoming Telecom
  // call, new bridge methods) and react-native-callkeep is gone; it must not reach a 0.3.12 APK.
  //
  // 0.3.14: a paused or held call lets go of its Telecom call (and registers again on resume);
  // the outputs event carries `watching`. The JS waits on it, so it must not reach a 0.3.13 APK.
  //
  // 0.3.15: the call notification's buttons are Mute and Pause beside Android's Hang up (hands-free
  // is left to the app); the service sends `pause`.
  //
  // 0.3.16: the call notification has only Pause beside Android's Hang up; mute is left to the app.
  //
  // 0.3.17: the composer's input is the live-markdown input (native chip spans), which needs
  // react-native-worklets linked into the APK; the JS imports both, so it must not reach a 0.3.16 APK.
  //
  // 0.3.18: expo-network, so the Connection page reads the OS's network state instead of asking a third party.
  // 0.3.19: new notification sounds (res/raw/patch_normal.wav, patch_timer.wav) on new
  // channels; the JS that creates them must not reach a 0.3.18 APK without the sounds.
  //
  // 0.3.20: a timer rings natively until it is stopped (TimerRingNotification.kt), and the app
  // tells the server so when it registers; it must not reach a 0.3.19 APK.
  //
  // 0.3.21: a headset's button pauses a call and its play button resumes it (TelecomCall.kt,
  // CallMediaButton.kt); native only, the JS is unchanged.
  //
  // 0.3.22: expo-updates refuses an over-the-air update dated before the APK's own bundle or
  // before one the phone already has (patches/expo-updates@58.0.23.patch): native, so only an
  // APK with it is protected.
  // 0.3.23: the release signing password is no longer in build.gradle.
  // 0.3.24: a release built without the signing password fails rather than coming out unsigned.
  // 0.3.25: a share may only name another app's files (IncomingFile.kt); native only, the JS is unchanged.
  // 0.3.27: a pasted image may only be another app's, or one copied in Patch (IncomingFile.kt); native only.
  // 0.3.28: PatchApkInstaller installs a new APK; the JS throws without it.
  // 0.3.29: a share is handed to the app once; a recreated activity no longer reads the old one again
  // (PatchShareModule.kt).
  // 0.3.30: expo-secure-store, which holds the key of the app's encrypted storage.
  // 0.3.31: a share and a paste come in through one class (IncomingFile.kt); native only.
  // 0.3.32: PatchVoiceHandover gives Patch Voice its pairing code; the JS throws without it.
  // 0.3.33: PatchApkInstaller.install takes the package to install as, which the JS passes.
  // 0.3.34: a call push wakes the JS task PatchCallWake, which rings once the server confirms the call;
  // an older APK rings from the push itself, and starts a decline task this JS does not have.
  // 0.3.35: a call or timer push wakes the JS task PatchRingWake, which rings a timer through
  // PatchVoiceAudioService.ringTimer; an older APK starts PatchCallWake, which this JS does not have.
  // 0.3.36: five more home-screen widgets; the JS hands them their chats through PatchHomeWidgets.setChats,
  // which an older APK does not have.
  // 0.3.37: PatchDeviceCheck holds the device check key (plugins/withDeviceCheck.js); the JS throws without it.
  // 0.3.38: a microphone Android silences ends the recording (MicCapture.kt); native only.
  //
  // 0.3.39: Patch Voice moved to its own repository and the voice flavour and screens left this
  // bundle (spec/07 § Voice-only app). An installed Patch Voice is on 0.3.38 and must not be
  // offered this bundle, which has no voice screens: it is on another runtime from here on.
  // 0.3.40: a call hung up while Android is still taking it is hung up when it arrives (TelecomCall.kt); native only.
  // 0.3.41: a sheet opens with the keyboard up when a field in it has the focus (ModalKeyboardPackage.kt); native only.
  runtimeVersion: '0.3.41',
  updates: {
    // Never contacted. The app points the updater at ITS server once paired
    // (src/lib/otaUpdates.ts), and nothing checks before that: there is no
    // check on launch, and the JS only checks once a launch is running with
    // that address. expo-updates needs a build-time URL to be enabled at all.
    url: `https://u.expo.dev/${EAS_PROJECT_ID}`,
    // The JS decides when to check (it knows the server's address, the native
    // launch does not). A fetched update is LAUNCHED at the next cold start,
    // never swapped into the running app — spec/11 "NO automatic reload".
    checkAutomatically: 'NEVER',
    fallbackToCacheTimeout: 0,
    // Required by the runtime URL override. What it gives up — dropping a
    // downloaded update when the URL changes — matters for an update source
    // nobody vouches for; here every update must carry CI's signature (below),
    // and expo-updates still rolls back an update that crashes on launch.
    disableAntiBrickingMeasures: true,
    // Only an update signed with the release key is accepted
    // (scripts/build-mobile-update.mjs). The certificate is public; its key
    // is the CI secret PATCH_UPDATE_SIGNING_KEY.
    codeSigningCertificate: './certs/certificate.pem',
    codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
  },
  // iOS (spec/15 § iOS). The native ios/ project is generated by CI
  // (`expo prebuild --platform ios`) and never committed. The bundle id matches
  // the Android package so the two read as one app. Every usage string is
  // required by Apple at upload: a missing one is rejected, not defaulted.
  ios: {
    bundleIdentifier: 'dev.patchhq.app',
    buildNumber: '1',
    supportsTablet: false,
    infoPlist: {
      NSMicrophoneUsageDescription:
        'Patch records your voice for voice notes, calls and dictation.',
      NSSpeechRecognitionUsageDescription: 'Patch turns your speech into text for dictation.',
      NSPhotoLibraryUsageDescription: 'Patch attaches photos you choose to a chat.',
      NSCameraUsageDescription: 'Patch needs the camera to scan pairing QR codes and take photos.',
      UIBackgroundModes: ['audio', 'remote-notification'],
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: 'dev.patchhq.app',
    versionCode: 1,
    allowBackup: false,
    googleServicesFile: './google-services.json',
    // Adaptive launcher icon (spec/15 § App icon). A circular green icon: the
    // foreground is the tile green drawn as a disc (with the "p") on a
    // transparent canvas and there is no background layer, so whatever shape
    // the launcher masks to, the icon stays a circle.
    adaptiveIcon: {
      foregroundImage: './assets/launcher-icon.png',
      monochromeImage: './assets/adaptive-icon-monochrome.png',
      backgroundColor: '#00000000',
    },
    permissions: [
      'INTERNET',
      'RECORD_AUDIO',
      'MODIFY_AUDIO_SETTINGS',
      'BLUETOOTH',
      'BLUETOOTH_CONNECT',
      'CAMERA',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MICROPHONE',
      'FOREGROUND_SERVICE_PHONE_CALL',
      'POST_NOTIFICATIONS',
      // The call notification asks to be a Live Update (Android 16+): pinned,
      // expanded, at the top of the lock screen and the shade.
      'POST_PROMOTED_NOTIFICATIONS',
      'BIND_TELECOM_CONNECTION_SERVICE',
      'CALL_PHONE',
      'READ_PHONE_STATE',
      'MANAGE_OWN_CALLS',
      // An agent's call rings full screen over the lock screen (spec/15 § Ringing full screen).
      // Android 14+ has the user allow it; the app asks when calls are turned on.
      'USE_FULL_SCREEN_INTENT',
      'WAKE_LOCK',
      'VIBRATE',
      // Install a downloaded build of this app (spec/11 § Mobile updates).
      // Android still asks the user to confirm every install.
      'REQUEST_INSTALL_PACKAGES',
    ],
  },
  plugins: [
    ['expo-font', { fonts: APP_FONTS }],
    ['expo-video', { supportsBackgroundPlayback: true, supportsPictureInPicture: false }],
    // No developer sitemap in a shipped app; unknown links get app/+not-found.tsx.
    ['expo-router', { sitemap: false }],
    [
      'expo-build-properties',
      // R8 stays off for this jump (onnxruntime and Core-Telecom need keep
      // rules before it can be turned on); the SDK 58 template turns it on.
      { android: { enableMinifyInReleaseBuilds: false, minSdkVersion: 29 } },
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'Patch needs the camera to scan pairing QR codes.',
      },
    ],
    [
      'expo-notifications',
      {
        color: '#3a5e2c',
        // The notification sounds (spec/09 § Notification sounds), played by the
        // `patch_messages_v2`, `patch_urgent_v2`, `patch_question_v2` and `patch_timer`
        // channels. The prebuild copies them into res/raw/.
        // And the agent-calling triplet, which an agent's call rings with on the ringer (spec/15 § Incoming call).
        sounds: [
          './assets/sounds/patch_normal.wav',
          './assets/sounds/patch_urgent.wav',
          './assets/sounds/patch_question.wav',
          './assets/sounds/patch_timer.wav',
          './assets/sounds/call_agent_calling.wav',
        ],
      },
    ],
    ['expo-secure-store', { configureAndroidBackup: false, faceIDPermission: false }],
    './plugins/withConnectionService',
    './plugins/withShareIntent',
    './plugins/withImagePaste',
    ['./plugins/withNativePackage', 'ModalKeyboardPackage'],
    './plugins/withCrashCapture',
    './plugins/withDeveloperLog',
    './plugins/withReadyChip',
    './plugins/withHomeScreen',
    './plugins/withPhoneControl',
    ['./plugins/withNativeModule', 'PatchApkInstaller'],
    './plugins/withDeviceCheck',
    './plugins/withSchemeChrome',
    './plugins/withReleaseSigning',
    './plugins/withVersionCode',
    './plugins/withGradleJvmArgs',
    './plugins/withLauncherIcons',
    './plugins/withVoiceHandover',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#ebe7dc',
        image: './assets/adaptive-icon.png',
        // Android's SplashScreen API (API 31+) always masks this icon to a
        // circle 192dp in diameter within a 288dp canvas — NOT a square. A
        // full-bleed square logo (adaptive-icon.png has no safe-zone padding,
        // by design, since it's meant for a launcher mask) needs a width no
        // greater than 192/sqrt(2) ≈ 136dp to keep all four corners inside
        // that circle. 160 put the corners outside it, so the green square's
        // corners were clipped off on cold start — the "edges cut off" bug.
        imageWidth: 130,
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    eas: {
      projectId: EAS_PROJECT_ID,
    },
  },
};

export default config;

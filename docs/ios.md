# Patch on iPhone

Status: the build pipeline and config are prepared; nothing can be uploaded until an Apple Developer account exists. `expo prebuild --platform ios` and `pod install` have been run on a Mac against SDK 58; nothing has run on an iPhone.

## What is ready

- `apps/mobile/app.config.ts` declares iOS (bundle id `dev.patchhq.app`, usage strings, background audio and remote notification modes). The `ios/` project is generated in CI and never committed.
- `apps/mobile/eas.json` has an `ios` build profile.
- `.github/workflows/ios.yml` builds on a `macos-26` runner and uploads to TestFlight. Manual trigger only; it fails naming the first missing secret.
- Toolchain, from Expo SDK 58 / React Native 0.88 (New Architecture only): Xcode 26.4 or newer (the workflow selects `Xcode_26.4.app`), iOS deployment target 16.4, and a prebuild that emits `SceneDelegate.swift` (scene lifecycle). `react-native-mmkv` 4 and `react-native-nitro-modules` come in through CocoaPods.
- `apps/mobile/__tests__/iosConfig.test.ts` guards the config and that Android-only native modules stay behind platform checks.

## The blocker: Tom enrols

1. Enrol in the Apple Developer Program (99 USD/year) at developer.apple.com.
2. Register the App ID `dev.patchhq.app` with Push Notifications enabled, and create the app in App Store Connect.
3. Create an Apple Distribution certificate and an App Store provisioning profile for it; export the certificate as .p12.
4. Create an App Store Connect API key (Admin or App Manager).
5. Create an iOS app in the app's Firebase project and download GoogleService-Info.plist; upload the APNs key to Firebase for push.
6. Add the secrets listed at the top of `ios.yml` to the GitHub repo's `ios` environment (base64 the files) and run the workflow. Store them in the Agents vault too.
7. Install TestFlight on the phone and accept the invite.

## Work that remains after enrolment (native, needs a Mac or CI to verify)

On iOS the Android-only native modules report absent and their features are off, as designed. Each needs a Swift counterpart to reach parity (spec/15 lists the parity rule):

- Voice mic and TTS (PatchVoiceMic, PatchVoiceTts): AVAudioEngine.
- Phone speech recogniser (PatchSpeech): SFSpeechRecognizer.
- Image paste and share sheet (PatchPaste, PatchShare): UIPasteboard and a share extension.
- Crash capture (PatchCrash).
- Incoming Manager call UI: CallKit via react-native-callkeep, plus PushKit for waking the app.
- **Before the first build:** the rule that an over-the-air update is never older than the app or than any update it has had (`patches/expo-updates@*.patch`) is written for Android only. `ios.yml` refuses to build until the same rule is in `LoaderSelectionPolicyFilterAware.swift`, since an older update stays validly signed.
- Over-the-air updates work through expo-updates; the in-app APK installer does not apply, TestFlight replaces it.
- Notification actions (Reply, Approve/Deny) via UNNotificationCategory.

These are tracked as separate tasks in the App updates queue.

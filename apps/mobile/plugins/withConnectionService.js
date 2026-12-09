// Expo config plugin: wire react-native-callkeep's Android ConnectionService
// into the prebuild. Per spec/15 ## Manager incoming-call UX:
//   - Phone shows the native incoming-call UI via Android ConnectionService.
//   - Foreground service starts; AUDIOFOCUS_GAIN requested.
//
// Also installs (per spec/15):
//   - The VoiceAudioService foreground service + its PatchVoiceAudioService
//     RN native module (## Native specifics — "Foreground service while voice
//     is active"; ## Mobile equivalent of the menu bar — persistent shade
//     notification). Without the module, src/lib/voiceAudioService.ts throws
//     "native module missing" at runtime and background voice silently dies.
//   - Android launcher long-press shortcuts: "Call Manager", "Manager voice note",
//     "New chat" (## Mobile equivalent of the menu bar).
//
// Permissions are declared in app.config.ts. NO FALLBACK: if AndroidManifest
// is missing the relevant nodes we throw.
//
// Written as plain JS so Expo's plugin resolver can require it without a
// TypeScript loader.

const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
  withStringsXml,
  withAppBuildGradle,
  AndroidConfig,
} = require('expo/config-plugins');

const PKG = 'dev.patchhq.app';
const PKG_PATH = PKG.split('.').join('/');

// ---------------------------------------------------------------------------
// 1. Manifest services (ConnectionService + VoiceAudioService) + shortcuts
//    meta-data on the launcher activity.
// ---------------------------------------------------------------------------
const withManifestNodes = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application && cfg.modResults.manifest.application[0];
    if (!app) {
      throw new Error(
        'withConnectionService: AndroidManifest has no <application> node. ' +
          'Did expo prebuild run successfully first?',
      );
    }
    // Point the app at our loopback-only cleartext network security config so
    // a release build can reach a local http dev/self-hosted stack (the
    // res/xml file is written by withNativeFiles below).
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';

    // EAS requires a channel on every update request and returns HTTP 400
    // without one, so an APK built here with no channel can never receive an
    // OTA. `eas build` injects this meta-data automatically; a local
    // `gradlew assembleRelease` (how this repo actually builds, per the
    // mobile README) does not — so without codifying it here, a bare
    // `expo prebuild` silently wipes it and OTA breaks with no error, only a
    // client that quietly never updates. Keep in lockstep with eas.json's
    // preview profile channel.
    app['meta-data'] = app['meta-data'] || [];
    if (
      !app['meta-data'].some(
        (m) =>
          m.$ &&
          m.$['android:name'] === 'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY',
      )
    ) {
      app['meta-data'].push({
        $: {
          'android:name': 'expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY',
          'android:value': '{"expo-channel-name":"preview"}',
        },
      });
    }

    app.service = app.service || [];

    if (
      !app.service.some(
        (s) => s.$ && s.$['android:name'] === 'io.wazo.callkeep.VoiceConnectionService',
      )
    ) {
      app.service.push({
        $: {
          'android:name': 'io.wazo.callkeep.VoiceConnectionService',
          'android:label': 'Patch',
          'android:permission': 'android.permission.BIND_TELECOM_CONNECTION_SERVICE',
          'android:foregroundServiceType': 'phoneCall|microphone',
          'android:exported': 'true',
        },
        'intent-filter': [
          { action: [{ $: { 'android:name': 'android.telecom.ConnectionService' } }] },
        ],
      });
    }

    if (!app.service.some((s) => s.$ && s.$['android:name'] === `${PKG}.VoiceAudioService`)) {
      app.service.push({
        $: {
          'android:name': `${PKG}.VoiceAudioService`,
          'android:foregroundServiceType': 'microphone',
          'android:exported': 'false',
        },
      });
    }

    // Launcher shortcuts meta-data on the MAIN/LAUNCHER activity.
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    mainActivity['meta-data'] = mainActivity['meta-data'] || [];
    if (
      !mainActivity['meta-data'].some((m) => m.$ && m.$['android:name'] === 'android.app.shortcuts')
    ) {
      mainActivity['meta-data'].push({
        $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' },
      });
    }

    return cfg;
  });

// ---------------------------------------------------------------------------
// 2. Shortcut labels (strings.xml).
// ---------------------------------------------------------------------------
const withShortcutStrings = (config) =>
  withStringsXml(config, (cfg) => {
    const want = {
      shortcut_call_manager: 'Call Manager',
      shortcut_manager_voice_note: 'Manager voice note',
      shortcut_new_chat: 'New chat',
    };
    for (const [name, value] of Object.entries(want)) {
      cfg.modResults = AndroidConfig.Strings.setStringItem(
        [{ _: value, $: { name, translatable: 'false' } }],
        cfg.modResults,
      );
    }
    return cfg;
  });

// ---------------------------------------------------------------------------
// 3. Write res/xml/shortcuts.xml + the VoiceAudioService Kotlin sources.
// ---------------------------------------------------------------------------
// Network security config: Android 9+ blocks cleartext (http://) traffic by
// default in RELEASE builds (Expo only enables `usesCleartextTraffic` in the
// debug manifest). The production server is HTTPS (your Patch domain), but
// a release APK pointed at a LOCAL dev/self-hosted stack reaches it over plain
// http on loopback (localhost / 10.0.2.2 emulator host bridge / 127.0.0.1).
// Without this the WS + REST calls silently fail and the app sits forever on
// "Reconnecting…". We permit cleartext ONLY to those loopback dev hosts and
// keep it disabled for every other domain — production HTTPS is unaffected.
const NETWORK_SECURITY_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`;

const SHORTCUTS_XML = `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <shortcut android:shortcutId="call_manager" android:enabled="true" android:shortcutShortLabel="@string/shortcut_call_manager">
    <intent android:action="android.intent.action.VIEW" android:data="patch://call?chat=thread_manager" android:targetClass="${PKG}.MainActivity" android:targetPackage="${PKG}" />
  </shortcut>
  <shortcut android:shortcutId="manager_voice_note" android:enabled="true" android:shortcutShortLabel="@string/shortcut_manager_voice_note">
    <intent android:action="android.intent.action.VIEW" android:data="patch://voice-note?chat=thread_manager" android:targetClass="${PKG}.MainActivity" android:targetPackage="${PKG}" />
  </shortcut>
  <shortcut android:shortcutId="new_chat" android:enabled="true" android:shortcutShortLabel="@string/shortcut_new_chat">
    <intent android:action="android.intent.action.VIEW" android:data="patch://new-chat" android:targetClass="${PKG}.MainActivity" android:targetPackage="${PKG}" />
  </shortcut>
</shortcuts>
`;

const VOICE_SERVICE_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'VoiceAudioService.kt'),
  'utf8',
);
const VOICE_MODULE_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'PatchVoiceAudioServiceModule.kt'),
  'utf8',
);
const VOICE_PACKAGE_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'PatchVoiceAudioServicePackage.kt'),
  'utf8',
);
const VOICE_MIC_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'PatchVoiceMicModule.kt'),
  'utf8',
);
const SPEECH_KT = fs.readFileSync(path.join(__dirname, 'native', 'PatchSpeechModule.kt'), 'utf8');
// A direct call's on-phone engines (spec/07 § Direct calls) and Smart Turn's
// features, with their JVM check.
const DIRECT_CALL_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'PatchDirectCallModule.kt'),
  'utf8',
);
const SMART_TURN_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'SmartTurnFeatures.kt'),
  'utf8',
);
const SMART_TURN_TEST_KT = fs.readFileSync(
  path.join(__dirname, 'native-test', 'SmartTurnFeaturesTest.kt'),
  'utf8',
);
// A voice agent call's own transport, run on native threads in the service
// (spec/07 § A call keeps going in the background), and the microphone and
// playback it shares with the JS-facing modules; CallFrames has a JVM check.
const CALL_KT = [
  'CallTransport.kt',
  'CallFrames.kt',
  'MicCapture.kt',
  'PcmPlayer.kt',
  'PatchCallSoundsModule.kt',
  'TelecomCall.kt',
  'CallNotificationText.kt',
  'PlaybackLeadIn.kt',
].map(
  (file) => [file, fs.readFileSync(path.join(__dirname, 'native', file), 'utf8')],
);
const CALL_TESTS_KT = ['CallFramesTest.kt', 'CallNotificationTextTest.kt', 'PlaybackLeadInTest.kt'].map(
  (file) => [file, fs.readFileSync(path.join(__dirname, 'native-test', file), 'utf8')],
);
const VOICE_TTS_KT = fs.readFileSync(
  path.join(__dirname, 'native', 'PatchVoiceTtsModule.kt'),
  'utf8',
);

const withNativeFiles = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const root = cfg.modRequest.platformProjectRoot; // android/
      const xmlDir = path.join(root, 'app/src/main/res/xml');
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(path.join(xmlDir, 'shortcuts.xml'), SHORTCUTS_XML);
      fs.writeFileSync(path.join(xmlDir, 'network_security_config.xml'), NETWORK_SECURITY_XML);

      const javaDir = path.join(root, 'app/src/main/java', PKG_PATH);
      fs.mkdirSync(javaDir, { recursive: true });
      fs.writeFileSync(path.join(javaDir, 'VoiceAudioService.kt'), VOICE_SERVICE_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchVoiceAudioServiceModule.kt'), VOICE_MODULE_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchVoiceAudioServicePackage.kt'), VOICE_PACKAGE_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchVoiceMicModule.kt'), VOICE_MIC_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchVoiceTtsModule.kt'), VOICE_TTS_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchSpeechModule.kt'), SPEECH_KT);
      fs.writeFileSync(path.join(javaDir, 'PatchDirectCallModule.kt'), DIRECT_CALL_KT);
      fs.writeFileSync(path.join(javaDir, 'SmartTurnFeatures.kt'), SMART_TURN_KT);
      for (const [file, src] of CALL_KT) fs.writeFileSync(path.join(javaDir, file), src);
      const testDir = path.join(root, 'app/src/test/java', PKG_PATH);
      fs.mkdirSync(testDir, { recursive: true });
      fs.writeFileSync(path.join(testDir, 'SmartTurnFeaturesTest.kt'), SMART_TURN_TEST_KT);
      for (const [file, src] of CALL_TESTS_KT) fs.writeFileSync(path.join(testDir, file), src);
      return cfg;
    },
  ]);

// ---------------------------------------------------------------------------
// 4. Register the package in MainApplication.kt.
// ---------------------------------------------------------------------------
const withPackageRegistration = (config) =>
  withMainApplication(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (!src.includes('PatchVoiceAudioServicePackage()')) {
      src = src.replace(
        /val packages = PackageList\(this\)\.packages\n/,
        'val packages = PackageList(this).packages\n' +
          '            // Hand-rolled foreground-audio-service module (not autolinked) —\n' +
          '            // keeps the voice session alive while backgrounded (spec/15).\n' +
          '            packages.add(PatchVoiceAudioServicePackage())\n',
      );
      if (!src.includes('PatchVoiceAudioServicePackage()')) {
        throw new Error(
          'withConnectionService: could not register PatchVoiceAudioServicePackage in ' +
            'MainApplication.kt — the getPackages() anchor changed.',
        );
      }
      cfg.modResults.contents = src;
    }
    return cfg;
  });

// ---------------------------------------------------------------------------
// 5. Smart Turn runs on onnxruntime-android; its feature port has a JVM test.
// ---------------------------------------------------------------------------
const DIRECT_CALL_DEPENDENCIES = [
  '    // Smart Turn on the phone for a direct call (spec/07 § Direct calls).',
  '    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.20.0")',
  '    testImplementation("junit:junit:4.13.2")',
  '    // org.json is a stub in JVM tests; CallFramesTest needs the real one.',
  '    testImplementation("org.json:json:20240303")',
].join('\n');

// Each call is a Core-Telecom VoIP call (TelecomCall.kt): Android does its audio.
// 1.1.0 adds the starting-endpoint API (the call never begins on the earpiece).
const TELECOM_DEPENDENCY = [
  '    // A Patch call is a phone call to Android (spec/07 § The call is a phone call).',
  '    implementation("androidx.core:core-telecom:1.1.0")',
].join('\n');

const KOTLIN_COMPILE_PIN = "\n// patch-kotlin-compile-pin: core-telecom 1.1.0 is built with Kotlin 2.x and pulls kotlin-stdlib 2.2.x,\n// which this project's Kotlin 1.9.24 compiler cannot read. Compile against the 1.9 stdlib and skip\n// the library's metadata check; the app still runs on the newer stdlib (it is backward compatible).\nconfigurations.configureEach { c ->\n    if (c.name.endsWith(\"CompileClasspath\")) {\n        c.resolutionStrategy.eachDependency { d ->\n            if (d.requested.group == \"org.jetbrains.kotlin\" && d.requested.name.startsWith(\"kotlin-stdlib\")) {\n                d.useVersion(rootProject.ext.kotlinVersion)\n            }\n        }\n    }\n}\nandroid {\n    kotlinOptions {\n        freeCompilerArgs += [\"-Xskip-metadata-version-check\"]\n    }\n}\n";

const withDirectCallDependencies = (config) =>
  withAppBuildGradle(config, (cfg) => {
    let src = cfg.modResults.contents;
    const anchor = 'implementation("com.facebook.react:react-android")';
    if (!src.includes(anchor)) {
      throw new Error(
        'withConnectionService: could not add the call dependencies to app/build.gradle (no react-android line)',
      );
    }
    if (!src.includes('onnxruntime-android')) {
      src = src.replace(anchor, `${anchor}\n\n${DIRECT_CALL_DEPENDENCIES}`);
    }
    if (!src.includes('androidx.core:core-telecom')) {
      src = src.replace(anchor, `${anchor}\n\n${TELECOM_DEPENDENCY}`);
    }
    if (!src.includes('patch-kotlin-compile-pin')) src += KOTLIN_COMPILE_PIN;
    cfg.modResults.contents = src;
    return cfg;
  });

module.exports = (config) =>
  withDirectCallDependencies(
    withPackageRegistration(withNativeFiles(withShortcutStrings(withManifestNodes(config)))),
  );

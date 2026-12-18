// Expo config plugin: Patch Voice, the voice-only app (spec/07 § Voice-only app),
// as a second Gradle product flavour of this one Android project.
//
//   patch  dev.patchhq.app    "Patch"        — unchanged: the app already installed
//   voice  dev.patchhq.voice  "Patch Voice"  — its own icon, no share sheet, no widgets,
//                                              no incoming-call service, no patch:// scheme
//
// Both run ONE JavaScript bundle; the bundle reads the application id and shows the
// voice-only screens in Patch Voice (src/lib/appVariant.ts). So everything native stays
// in src/main and the voice flavour only SUBTRACTS (a manifest overlay) and re-skins
// (name, icons). `namespace` stays dev.patchhq.app, so the Kotlin classes keep their
// package; only the installed application id differs.
//
// (The flavour cannot be called `main`: that is the name of the default source set,
// and the Android Gradle plugin refuses it.)

const fs = require('fs');
const path = require('path');
const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');

const VOICE_ID = 'dev.patchhq.voice';
const RES = path.join(__dirname, 'res-voice');

const FLAVORS = `
    flavorDimensions "app"
    productFlavors {
        patch {
            dimension "app"
        }
        voice {
            dimension "app"
            applicationId '${VOICE_ID}'
        }
    }
`;

// What the voice flavour removes from the merged manifest. Each intent filter is
// listed exactly as src/main declares it: the merger matches a filter by its
// contents.
const VOICE_MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">
  <application>
    <!-- Home-screen widgets and the launcher shortcuts that open patch:// links. -->
    <service android:name="dev.patchhq.app.UnreadRowsService" tools:node="remove"/>
    <receiver android:name="dev.patchhq.app.CallWidgetProvider" tools:node="remove"/>
    <receiver android:name="dev.patchhq.app.UnreadWidgetProvider" tools:node="remove"/>
    <!-- The incoming-call ringing: Patch Voice never rings (spec/07 § Voice-only app). -->
    <service android:name="dev.patchhq.app.PatchMessagingService" tools:node="remove"/>
    <service android:name="dev.patchhq.app.CallDeclineTaskService" tools:node="remove"/>
    <activity android:name="dev.patchhq.app.IncomingCallActivity" tools:node="remove"/>
    <activity android:name=".MainActivity">
      <meta-data android:name="android.app.shortcuts" tools:node="remove"/>
      <!-- The patch:// scheme: Patch Voice answers patch-voice:// only. -->
      <intent-filter tools:node="remove">
        <action android:name="android.intent.action.VIEW"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <category android:name="android.intent.category.BROWSABLE"/>
        <data android:scheme="patch"/>
      </intent-filter>
      <!-- The share sheet. -->
      <intent-filter tools:node="remove">
        <action android:name="android.intent.action.SEND"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <data android:mimeType="*/*"/>
      </intent-filter>
      <intent-filter tools:node="remove">
        <action android:name="android.intent.action.SEND_MULTIPLE"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <data android:mimeType="*/*"/>
      </intent-filter>
      <intent-filter>
        <action android:name="android.intent.action.VIEW"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <category android:name="android.intent.category.BROWSABLE"/>
        <data android:scheme="patch-voice"/>
      </intent-filter>
    </activity>
  </application>
</manifest>
`;

const VOICE_STRINGS = `<resources>
  <string name="app_name">Patch Voice</string>
</resources>
`;

const withGradle = (config) =>
  withAppBuildGradle(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (src.includes('productFlavors')) return cfg;
    const defaultConfig = /( {4}defaultConfig \{[\s\S]*?\n {4}\}\n)/;
    if (!defaultConfig.test(src) || !src.includes('    autolinkLibrariesWithApp()')) {
      throw new Error('withVoiceFlavor: app/build.gradle anchors changed.');
    }
    src = src.replace(defaultConfig, `$1${FLAVORS}`);
    // With flavours the variants are patchDebug / voiceDebug; the template lists only `debug`.
    src = src.replace(
      '    autolinkLibrariesWithApp()',
      '    debuggableVariants = ["patchDebug", "voiceDebug"]\n\n    autolinkLibrariesWithApp()',
    );
    cfg.modResults.contents = src;
    return cfg;
  });

const withFiles = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const voice = path.join(cfg.modRequest.platformProjectRoot, 'app/src/voice');
      fs.mkdirSync(path.join(voice, 'res/values'), { recursive: true });
      fs.writeFileSync(path.join(voice, 'AndroidManifest.xml'), VOICE_MANIFEST);
      fs.writeFileSync(path.join(voice, 'res/values/strings.xml'), VOICE_STRINGS);
      fs.cpSync(RES, path.join(voice, 'res'), { recursive: true });
      return cfg;
    },
  ]);

module.exports = (config) => withFiles(withGradle(config));

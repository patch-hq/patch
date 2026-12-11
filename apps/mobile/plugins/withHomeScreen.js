// Config plugin: everything Patch puts on the Android home screen — the Call
// widget, the Unread list widget and the three launcher shortcuts. The
// resources and Kotlin live in plugins/home/, laid out as android/app/src/main
// and copied over it; this adds the manifest entries and registers the module.

const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

const PKG = 'dev.patchhq.app';

const receiver = (name, info, label) => ({
  $: {
    'android:name': `${PKG}.${name}`,
    'android:exported': 'true',
    'android:label': `@string/${label}`,
  },
  'intent-filter': [
    { action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }] },
  ],
  'meta-data': [
    { $: { 'android:name': 'android.appwidget.provider', 'android:resource': `@xml/${info}` } },
  ],
});

const withManifest = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application[0];
    app.receiver = [
      ...(app.receiver ?? []),
      receiver('CallWidgetProvider', 'call_widget_info', 'shortcut_call_manager'),
      receiver('UnreadWidgetProvider', 'unread_widget_info', 'unread_widget_label'),
    ];
    app.service = [
      ...(app.service ?? []),
      {
        $: {
          'android:name': `${PKG}.UnreadRowsService`,
          'android:permission': 'android.permission.BIND_REMOTEVIEWS',
          'android:exported': 'false',
        },
      },
    ];
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    main['meta-data'] = [
      ...(main['meta-data'] ?? []),
      { $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' } },
    ];
    return cfg;
  });

const withFiles = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      fs.cpSync(
        path.join(__dirname, 'home'),
        path.join(cfg.modRequest.platformProjectRoot, 'app/src/main'),
        {
          recursive: true,
        },
      );
      return cfg;
    },
  ]);

module.exports = (config) =>
  registerPackage(withFiles(withManifest(config)), 'PatchHomeWidgetsPackage');

// Config plugin: everything Patch puts on the Android home screen — its widgets,
// what their taps run, and the three launcher shortcuts. The
// resources and Kotlin live in plugins/home/, laid out as android/app/src/main
// and copied over it; this adds the manifest entries and registers the module.

const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

const PKG = 'dev.patchhq.app';
const TESTS = ['HomeFeedTest.kt', 'NoticeListTest.kt'];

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

const service = (name) => ({
  $: {
    'android:name': `${PKG}.${name}`,
    'android:permission': 'android.permission.BIND_REMOTEVIEWS',
    'android:exported': 'false',
  },
});

const activity = (name, theme, more) => ({
  $: {
    'android:name': `${PKG}.${name}`,
    'android:exported': 'false',
    'android:excludeFromRecents': 'true',
    'android:taskAffinity': '',
    'android:theme': theme,
    ...more,
  },
});

const withManifest = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application[0];
    app.receiver = [
      ...(app.receiver ?? []),
      receiver('CallWidgetProvider', 'call_widget_info', 'shortcut_call_manager'),
      receiver('UnreadWidgetProvider', 'unread_widget_info', 'unread_widget_label'),
      receiver('NewChatWidgetProvider', 'new_chat_widget_info', 'shortcut_new_chat'),
      receiver('ChatsWidgetProvider', 'chats_widget_info', 'chats_widget_label'),
      receiver('OneChatWidgetProvider', 'one_chat_widget_info', 'one_chat_widget_label'),
      receiver(
        'NotificationsWidgetProvider',
        'notifications_widget_info',
        'notifications_widget_label',
      ),
      // Ahead of Expo's own, which sits at priority -1.
      {
        $: { 'android:name': `${PKG}.PatchNotificationsService`, 'android:exported': 'false' },
        'intent-filter': [
          { action: [{ $: { 'android:name': 'expo.modules.notifications.NOTIFICATION_EVENT' } }] },
        ],
      },
    ];
    app.service = [
      ...(app.service ?? []),
      service('ChatRowsService'),
      service('NoticeRowsService'),
      { $: { 'android:name': `${PKG}.HomeActionService`, 'android:exported': 'false' } },
    ];
    app.activity.push(
      activity('HomeActionActivity', '@android:style/Theme.NoDisplay'),
      activity('HomeReplyActivity', '@style/HomeReplySheet', {
        'android:windowSoftInputMode': 'adjustResize|stateAlwaysVisible',
      }),
    );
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
      const root = path.join(cfg.modRequest.platformProjectRoot, 'app/src');
      fs.cpSync(path.join(__dirname, 'home'), path.join(root, 'main'), { recursive: true });
      const tests = path.join(root, 'test/java/dev/patchhq/app');
      fs.mkdirSync(tests, { recursive: true });
      for (const file of TESTS) {
        fs.copyFileSync(path.join(__dirname, 'native-test', file), path.join(tests, file));
      }
      return cfg;
    },
  ]);

module.exports = (config) =>
  registerPackage(withFiles(withManifest(config)), 'PatchHomeWidgetsPackage');

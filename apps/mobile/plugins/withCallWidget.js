// Config plugin: a home-screen widget that starts a call with one tap.
//
// The widget is a single button. Tapping it fires patch://call?chat=thread_manager
// at MainActivity, which resolveDeepLink turns into startVoiceCall. Native, so
// shipping it needs a fresh APK (runtimeVersion bump in app.config.ts).
//
// Mirrored by hand in android/app/src/main (that directory is committed): keep
// the two in step.

const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, withStringsXml, AndroidConfig } = require('expo/config-plugins');

const PKG = 'dev.patchhq.app';
const PKG_PATH = PKG.split('.').join('/');

const LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/call_widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/call_widget_bg"
    android:contentDescription="@string/call_widget_label">
  <ImageView
      android:layout_width="32dp"
      android:layout_height="32dp"
      android:layout_gravity="center"
      android:importantForAccessibility="no"
      android:src="@drawable/ic_call_widget" />
</FrameLayout>
`;

const BG_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <solid android:color="#3a5e2c" />
  <corners android:radius="28dp" />
</shape>
`;

const ICON_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
  <path
      android:fillColor="#FFFFFF"
      android:pathData="M6.62,10.79c1.44,2.83 3.76,5.14 6.59,6.59l2.2,-2.2c0.27,-0.27 0.67,-0.36 1.02,-0.24 1.12,0.37 2.33,0.57 3.57,0.57 0.55,0 1,0.45 1,1V20c0,0.55 -0.45,1 -1,1 -9.39,0 -17,-7.61 -17,-17 0,-0.55 0.45,-1 1,-1h3.5c0.55,0 1,0.45 1,1 0,1.25 0.2,2.45 0.57,3.57 0.11,0.35 0.03,0.74 -0.25,1.02l-2.2,2.2z" />
</vector>
`;

const PREVIEW_XML = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@drawable/call_widget_bg" />
  <item android:drawable="@drawable/ic_call_widget" android:gravity="center" android:width="32dp" android:height="32dp" />
</layer-list>
`;

const INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="56dp"
    android:minHeight="56dp"
    android:targetCellWidth="1"
    android:targetCellHeight="1"
    android:updatePeriodMillis="0"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen"
    android:initialLayout="@layout/call_widget"
    android:previewLayout="@layout/call_widget"
    android:previewImage="@drawable/call_widget_preview"
    android:description="@string/call_widget_label" />
`;

const PROVIDER_KT = fs.readFileSync(path.join(__dirname, 'native', 'CallWidgetProvider.kt'), 'utf8');

const withReceiver = (config) =>
  withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application && cfg.modResults.manifest.application[0];
    if (!app) throw new Error('withCallWidget: AndroidManifest has no <application> node.');
    app.receiver = app.receiver || [];
    if (!app.receiver.some((r) => r.$ && r.$['android:name'] === `${PKG}.CallWidgetProvider`)) {
      app.receiver.push({
        $: { 'android:name': `${PKG}.CallWidgetProvider`, 'android:exported': 'true' },
        'intent-filter': [{ action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }] }],
        'meta-data': [
          { $: { 'android:name': 'android.appwidget.provider', 'android:resource': '@xml/call_widget_info' } },
        ],
      });
    }
    return cfg;
  });

const withStrings = (config) =>
  withStringsXml(config, (cfg) => {
    cfg.modResults = AndroidConfig.Strings.setStringItem(
      [{ _: 'Call Patch', $: { name: 'call_widget_label', translatable: 'false' } }],
      cfg.modResults,
    );
    return cfg;
  });

const withFiles = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res');
      const write = (dir, name, body) => {
        fs.mkdirSync(path.join(res, dir), { recursive: true });
        fs.writeFileSync(path.join(res, dir, name), body);
      };
      write('layout', 'call_widget.xml', LAYOUT_XML);
      write('drawable', 'call_widget_bg.xml', BG_XML);
      write('drawable', 'ic_call_widget.xml', ICON_XML);
      write('drawable', 'call_widget_preview.xml', PREVIEW_XML);
      write('xml', 'call_widget_info.xml', INFO_XML);
      const javaDir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/java', PKG_PATH);
      fs.mkdirSync(javaDir, { recursive: true });
      fs.writeFileSync(path.join(javaDir, 'CallWidgetProvider.kt'), PROVIDER_KT);
      return cfg;
    },
  ]);

module.exports = (config) => withFiles(withStrings(withReceiver(config)));
module.exports.files = { LAYOUT_XML, BG_XML, ICON_XML, PREVIEW_XML, INFO_XML };

// Expo config plugin: the native window follows the OS colour scheme.
//
// AppTheme is a DayNight theme whose window background and status-bar icon tone
// come from night-qualified resources, and MainActivity re-applies them on a
// scheme switch (it handles `uiMode` itself, so it is not recreated). The colours
// match src/lib/theme.ts (__tests__/androidTheme.test.ts).
//
// There is no status-bar COLOUR here: the app is edge-to-edge (Android 15+
// enforces it and ignores `statusBarColor`), so the bar is transparent and the
// root layout paints the strip behind it (app/_layout.tsx StatusBarStrip).

const fs = require('fs');
const path = require('path');
const {
  withAndroidColors,
  withAndroidColorsNight,
  withAndroidStyles,
  withDangerousMod,
  withMainActivity,
  AndroidConfig,
} = require('expo/config-plugins');

const DAY = { window_background: '#f2f0ea', text_primary: '#000000' };
const NIGHT = {
  splashscreen_background: '#191817',
  window_background: '#191817',
  text_primary: '#ffffff',
};

const setColors = (modResults, colors) => {
  for (const [name, value] of Object.entries(colors)) {
    modResults = AndroidConfig.Colors.setColorItem(
      AndroidConfig.Resources.buildResourceItem({ name, value }),
      modResults,
    );
  }
  return modResults;
};

const withColors = (config) =>
  withAndroidColorsNight(
    withAndroidColors(config, (cfg) => {
      cfg.modResults = setColors(cfg.modResults, DAY);
      return cfg;
    }),
    (cfg) => {
      cfg.modResults = setColors(cfg.modResults, NIGHT);
      return cfg;
    },
  );

// `light_system_bars`: dark status-bar icons on the light scheme only.
const withBools = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res');
      for (const [dir, light] of [['values', true], ['values-night', false]]) {
        fs.mkdirSync(path.join(res, dir), { recursive: true });
        fs.writeFileSync(
          path.join(res, dir, 'bools.xml'),
          `<resources>\n  <bool name="light_system_bars">${light}</bool>\n</resources>\n`,
        );
      }
      return cfg;
    },
  ]);

const THEME_ITEMS = {
  'android:textColor': '@color/text_primary',
  'android:windowBackground': '@color/window_background',
  'android:windowLightStatusBar': '@bool/light_system_bars',
};

const withTheme = (config) =>
  withAndroidStyles(config, (cfg) => {
    const theme = cfg.modResults.resources.style.find((s) => s.$.name === 'AppTheme');
    if (!theme) throw new Error('withSchemeChrome: styles.xml has no AppTheme.');
    theme.$.parent = 'Theme.AppCompat.DayNight.NoActionBar';
    for (const [name, value] of Object.entries(THEME_ITEMS)) {
      const item = theme.item.find((i) => i.$.name === name);
      if (item) item._ = value;
      else theme.item.push({ $: { name }, _: value });
    }
    return cfg;
  });

const IMPORTS = [
  'import android.content.res.Configuration',
  'import androidx.core.content.ContextCompat',
  'import androidx.core.view.WindowCompat',
];

const CHROME_KT = `
  // This activity handles \`uiMode\` itself (manifest configChanges), so a
  // dark <-> light switch does not recreate it and the window keeps whatever
  // background and status bar it was created with. Re-apply them from the
  // night-qualified resources on every scheme change.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applySchemeChrome()
  }

  private fun applySchemeChrome() {
    window.setBackgroundDrawable(
      android.graphics.drawable.ColorDrawable(ContextCompat.getColor(this, R.color.window_background))
    )
    WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars =
      resources.getBoolean(R.bool.light_system_bars)
  }
`;

const ON_CREATE_END = '    super.onCreate(null)\n  }\n';

const withActivity = (config) =>
  withMainActivity(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (src.includes('applySchemeChrome')) return cfg;
    if (!src.includes(ON_CREATE_END) || !src.includes('import android.os.Bundle')) {
      throw new Error('withSchemeChrome: could not edit MainActivity.kt — the onCreate anchor changed.');
    }
    src = src.replace('import android.os.Bundle', `${IMPORTS.join('\n')}\nimport android.os.Bundle`);
    src = src.replace(
      ON_CREATE_END,
      '    super.onCreate(null)\n    applySchemeChrome()\n  }\n' + CHROME_KT,
    );
    cfg.modResults.contents = src;
    return cfg;
  });

module.exports = (config) => withActivity(withTheme(withBools(withColors(config))));

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { files } = require('../plugins/withCallWidget.js') as {
  files: Record<string, string>;
};
const main = path.join(__dirname, '../android/app/src/main');
const read = (p: string): string => fs.readFileSync(path.join(main, p), 'utf8');

describe('call widget: committed android/ mirrors the plugin', () => {
  it('layout, background, icon and provider info match', () => {
    expect(read('res/layout/call_widget.xml')).toBe(files.LAYOUT_XML);
    expect(read('res/drawable/call_widget_bg.xml')).toBe(files.BG_XML);
    expect(read('res/drawable/ic_call_widget.xml')).toBe(files.ICON_XML);
    expect(read('res/drawable/call_widget_preview.xml')).toBe(files.PREVIEW_XML);
    expect(read('res/xml/call_widget_info.xml')).toBe(files.INFO_XML);
    expect(files.INFO_XML).toContain('android:previewImage="@drawable/call_widget_preview"');
  });
  it('provider source is identical', () => {
    expect(read('java/dev/patchhq/app/CallWidgetProvider.kt')).toBe(
      fs.readFileSync(path.join(__dirname, '../plugins/native/CallWidgetProvider.kt'), 'utf8'),
    );
  });
  it('the manifest registers the widget receiver, and the tap opens patch://call', () => {
    const manifest = read('AndroidManifest.xml');
    expect(manifest).toContain('dev.patchhq.app.CallWidgetProvider');
    expect(manifest).toContain('@xml/call_widget_info');
    expect(read('java/dev/patchhq/app/CallWidgetProvider.kt')).toContain(
      'patch://call?chat=thread_manager',
    );
  });
  it('the launcher has a Call shortcut', () => {
    expect(read('res/xml/shortcuts.xml')).toContain('patch://call?chat=thread_manager');
  });
});

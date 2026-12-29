import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const template = path.join(__dirname, '../plugins/home');
const main = path.join(__dirname, '../android/app/src/main');
const files = fs
  .readdirSync(template, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.relative(template, path.join(e.parentPath, e.name)));

describe('home screen: committed android/ mirrors plugins/home', () => {
  it('has template files to mirror', () => {
    expect(files.length).toBeGreaterThan(0);
  });
  it.each(files)('%s is identical', (file) => {
    expect(fs.readFileSync(path.join(main, file), 'utf8')).toBe(
      fs.readFileSync(path.join(template, file), 'utf8'),
    );
  });
  const parts = [
    'CallWidgetProvider',
    'UnreadWidgetProvider',
    'NewChatWidgetProvider',
    'ChatsWidgetProvider',
    'OneChatWidgetProvider',
    'NotificationsWidgetProvider',
    'PatchNotificationsService',
    'ChatRowsService',
    'NoticeRowsService',
    'HomeActionService',
    'HomeActionActivity',
    'HomeReplyActivity',
  ];
  const manifest = fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8');
  const voice = fs.readFileSync(path.join(main, '../voice/AndroidManifest.xml'), 'utf8');
  it.each(parts)('%s is declared, and left out of Patch Voice', (part) => {
    expect(manifest).toContain(`android:name="dev.patchhq.app.${part}"`);
    expect(voice).toContain(`android:name="dev.patchhq.app.${part}" tools:node="remove"`);
  });
  it('the launcher shortcuts are declared', () => {
    expect(manifest).toContain('@xml/shortcuts');
  });
  it.each([
    'PatchNotificationsService',
    'HomeActionService',
    'HomeActionActivity',
    'HomeReplyActivity',
  ])('no other app can start %s, which acts', (part) => {
    const tag = new RegExp(`<\\w+ android:name="dev.patchhq.app.${part}"[^>]*>`).exec(manifest)![0];
    expect(tag).toContain('android:exported="false"');
  });
});

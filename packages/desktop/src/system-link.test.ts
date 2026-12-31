import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemLinkPath } from './system-link';

test('a new-chat link keeps its text and nothing else', () => {
  assert.equal(systemLinkPath('patch://new-chat'), '/new-chat');
  const text = encodeURIComponent(`a & b?\n\n50% + é #1 ${'long '.repeat(1000)}`);
  assert.equal(systemLinkPath(`patch://new-chat?text=${text}`), `/new-chat?text=${text}`);
  assert.equal(systemLinkPath('patch://new-chat?text=hi&draft=d1'), '/new-chat?text=hi');
});

test('a chat link opens that chat', () => {
  assert.equal(systemLinkPath('patch://chats/c1?seq=3'), '/chats/c1');
});

test('no other page opens from outside the app', () => {
  for (const link of [
    'patch://chats/c1/terminal',
    'patch://chats/new?folder=/tmp',
    'patch://chats/../welcome',
    'patch://welcome?machine=local',
    'patch://settings',
    'patch://app/app/chats/c1',
    'https://example.com/new-chat',
  ]) {
    assert.equal(systemLinkPath(link), null, link);
  }
});

test('the Mac app answers for patch:// links', () => {
  const config = readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  assert.match(config, /protocols:\n\s+- name: Patch\n\s+schemes: \[patch\]/);
});

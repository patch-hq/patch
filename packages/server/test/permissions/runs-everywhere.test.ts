import { expect, it } from 'vitest';
import { newlyRunEverywhere } from '../../src/permissions/runs-everywhere.js';

const run = (command: string, matcher?: string) => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [{ type: 'command', command }],
});
const newly = (before: object, after: object) =>
  newlyRunEverywhere(JSON.stringify(after), JSON.stringify(before));

const HAD = { hooks: { Stop: [run('a'), run('b', 'Bash')] }, language: 'french' };

it.each<[string, object, object]>([
  ['a first hook', {}, { hooks: { Stop: [run('a')] } }],
  ['one more', HAD, { hooks: { Stop: [...HAD.hooks.Stop, run('c')] } }],
  ['another command', HAD, { hooks: { Stop: [run('z')] } }],
  ['the same one for another event', HAD, { hooks: { PreToolUse: [run('a')] } }],
  ['the same one for every tool', HAD, { hooks: { Stop: [run('b')] } }],
])('a hook change is seen: %s', (_, before, after) => {
  expect(newly(before, after)).toEqual(['hooks']);
});

it('sees hooks turned back on, a plugin, and a command under any other key', () => {
  expect(newly({ ...HAD, disableAllHooks: true }, HAD)).toEqual(['disableAllHooks']);
  expect(newly({ enabledPlugins: { 'a@m': false } }, { enabledPlugins: { 'a@m': true } })).toEqual([
    'enabledPlugins',
  ]);
  expect(newly({}, { statusLine: { type: 'command', command: 'x' }, apiKeyHelper: 'y' })).toEqual([
    'apiKeyHelper',
    'statusLine',
  ]);
});

it.each<[string, object, object]>([
  ['another key', HAD, { ...HAD, language: 'german', model: 'm' }],
  ['the same hooks in another order', HAD, { hooks: { Stop: [...HAD.hooks.Stop].reverse() } }],
  ['a hook taken out', HAD, { hooks: { Stop: [run('a')] } }],
  ['every hook taken out', HAD, {}],
  ['hooks turned off', HAD, { ...HAD, disableAllHooks: true }],
  ['a plugin turned off', { enabledPlugins: { p: true } }, { enabledPlugins: { p: false } }],
])('leaves nothing new to run: %s', (_, before, after) => {
  expect(newly(before, after)).toEqual([]);
});

it('says nothing of a write the server refuses', () => {
  expect(newlyRunEverywhere('{', '')).toEqual([]);
});
